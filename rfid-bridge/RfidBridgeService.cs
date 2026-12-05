using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Vup.reader;
using Vup.utils;

namespace RacePulseRfidBridge
{
    /// <summary>
    /// Read-only VF-787P inventory bridge. Shared by the CLI host and Timing Station
    /// so both enforce identical EPC validation, cross-antenna dedupe, monotonic
    /// sub-millisecond timestamp anchoring, durable WAL spooling, and reconnect logic.
    /// </summary>
    public sealed class RfidBridgeService : IDisposable
    {
        private const int MaxSpoolQueuedEvents = 25000;
        private const int DeliveryBatchSize = 100;
        private const int SpoolFlushBatchSize = 100;
        private const int SpoolFlushIntervalMs = 40;
        private const int AckCompactionThreshold = 250;
        private const double IdleCompactionIntervalSeconds = 15.0;
        private const double ActiveReadWatchdogGraceSeconds = 10.0;

        [ThreadStatic]
        private static JavaScriptSerializer _threadJson;

        private static JavaScriptSerializer GetThreadJson()
        {
            var instance = _threadJson;
            if (instance == null)
            {
                instance = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
                _threadJson = instance;
            }
            return instance;
        }

        static RfidBridgeService()
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            if (ServicePointManager.DefaultConnectionLimit < 16)
                ServicePointManager.DefaultConnectionLimit = 16;
        }

        [DllImport("kernel32.dll", ExactSpelling = true)]
        private static extern void GetSystemTimePreciseAsFileTime(out long filetime);

        private static long GetPreciseUtcFileTime()
        {
            try
            {
                long ft;
                GetSystemTimePreciseAsFileTime(out ft);
                return ft;
            }
            catch (EntryPointNotFoundException)
            {
                return DateTime.UtcNow.ToFileTimeUtc();
            }
            catch (DllNotFoundException)
            {
                return DateTime.UtcNow.ToFileTimeUtc();
            }
        }

        private readonly HttpClient _http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        private readonly HttpClient _localHttp = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(5) };
        private readonly object _queueLock = new object();
        private readonly Queue<BridgeEvent> _pendingEvents = new Queue<BridgeEvent>();
        private readonly ConcurrentQueue<BridgeEvent> _spoolWriteQueue = new ConcurrentQueue<BridgeEvent>();
        private readonly object _spoolFileLock = new object();
        private readonly object _readerLock = new object();
        private readonly AutoResetEvent _queueSignal = new AutoResetEvent(false);
        private readonly AutoResetEvent _spoolSignal = new AutoResetEvent(false);
        private readonly object _dedupeLock = new object();
        private readonly Dictionary<string, long> _lastSeen = new Dictionary<string, long>();
        private readonly List<string> _staleKeysBuffer = new List<string>();
        private readonly Random _jitter = new Random();

        private long _readSequence;
        private long _anchorUtcFileTime;
        private long _anchorStopwatchTicks;
        private long _lastDriftWarnTick;
        private long _lastTagReadTicks;
        private long _lastCompactionTick;
        private long _lastHealthNotifyTick;
        private int _pendingCount;
        private int _spoolWriteQueuedCount;
        private int _ackedSinceCompaction;
        private int _deadLetterCount;
        private int _detectedAntennaPorts;
        private int[] _antennaPowersDbm = new int[0];
        private string _readerVersion = "";
        private bool _batchEndpointUnsupported;
        private BridgeConfig _config;
        private string _spoolPath;
        private string _ackPath;
        private string _deadLetterPath;
        private VupReader _reader;
        private AutoOutputDelegate _activeAutoOutputDelegate;
        private CancellationTokenSource _stopSource;
        private Task _senderTask;
        private Task _spoolWriterTask;
        private Task _watchdogTask;
        private volatile bool _isRunning;
        private volatile BridgeHealthState _healthState = BridgeHealthState.Stopped;
        private BridgeHealthState _lastNotifiedHealthState = BridgeHealthState.Stopped;
        private bool _lastNotifiedHadPending;
        private int _lastNotifiedDeadLetter = -1;

        public event EventHandler<BridgeLogEventArgs> LogReceived;
        public event EventHandler<TagReadEventArgs> TagRead;
        public event EventHandler<BridgeHealthEventArgs> HealthChanged;

        public bool IsRunning { get { return _isRunning; } }
        public int DetectedAntennaPorts { get { return _detectedAntennaPorts; } }
        public int[] AntennaPowersDbm { get { return _antennaPowersDbm; } }
        public string ReaderVersion { get { return _readerVersion; } }

        public int PendingCount
        {
            get { return Volatile.Read(ref _pendingCount); }
        }

        public int DeadLetterCount { get { return Volatile.Read(ref _deadLetterCount); } }

        public ReaderConnectionTestResult TestConnection(BridgeConfig config)
        {
            BridgeConfig.Validate(config);
            var activeAntennas = (config.Antennas ?? new int[0]).OrderBy(ant => ant).ToArray();
            if (_isRunning)
            {
                var runningAntennas = _config != null && _config.Antennas != null
                    ? _config.Antennas.OrderBy(ant => ant).ToArray()
                    : activeAntennas;
                return new ReaderConnectionTestResult
                {
                    Success = true,
                    Message = FormatReaderSummary("Reader is already connected and listening", _detectedAntennaPorts, runningAntennas, _antennaPowersDbm, _readerVersion),
                    ReaderVersion = _readerVersion,
                    DetectedAntennaPorts = _detectedAntennaPorts,
                    AntennaPowersDbm = _antennaPowersDbm,
                    ConfiguredAntennas = runningAntennas
                };
            }

            VupReader testReader = null;
            try
            {
                testReader = new NetVupReader(config.ReaderIp, config.ReaderPort, transport_protocol.tcp);
                var result = testReader.Connect();
                if (!result.Success)
                    return new ReaderConnectionTestResult { Success = false, Message = FormatReaderConnectionError(config.ReaderIp, config.ReaderPort, result.Message) };

                string version;
                int antCount;
                int[] powers;
                ReadReaderCapabilities(testReader, out version, out antCount, out powers);
                _readerVersion = version;
                _detectedAntennaPorts = antCount;
                _antennaPowersDbm = powers;

                if (antCount > 0)
                {
                    foreach (var ant in activeAntennas)
                    {
                        if (ant > antCount)
                        {
                            return new ReaderConnectionTestResult
                            {
                                Success = false,
                                Message = "Selected antenna ANT" + ant + " exceeds the reader's " + antCount + " detected antenna port(s).",
                                ReaderVersion = version,
                                DetectedAntennaPorts = antCount,
                                AntennaPowersDbm = powers,
                                ConfiguredAntennas = activeAntennas
                            };
                        }
                    }
                }

                return new ReaderConnectionTestResult
                {
                    Success = true,
                    Message = FormatReaderSummary("Connected to VF-787P at " + config.ReaderIp + ":" + config.ReaderPort, antCount, activeAntennas, powers, version),
                    ReaderVersion = version,
                    DetectedAntennaPorts = antCount,
                    AntennaPowersDbm = powers,
                    ConfiguredAntennas = activeAntennas
                };
            }
            catch (Exception ex)
            {
                return new ReaderConnectionTestResult { Success = false, Message = ex.Message };
            }
            finally
            {
                if (testReader != null)
                {
                    try { testReader.Disconnect(); }
                    catch (Exception ex) { WriteLog("Reader test disconnect warning: " + ex.Message, true); }
                }
            }
        }

        private static void ReadReaderCapabilities(VupReader reader, out string version, out int antCount, out int[] powers)
        {
            version = "";
            antCount = 0;
            powers = new int[0];

            try
            {
                var versionRes = reader.GetVersion();
                if (versionRes != null && versionRes.Success && !string.IsNullOrWhiteSpace(versionRes.Result))
                    version = versionRes.Result.Trim();
            }
            catch { }

            try
            {
                var antCountRes = reader.GetAntCount();
                if (antCountRes != null && antCountRes.Success && antCountRes.Result > 0)
                    antCount = antCountRes.Result;
            }
            catch { }

            try
            {
                var powersRes = reader.GetPowers();
                if (powersRes != null && powersRes.Success && powersRes.Result != null)
                    powers = powersRes.Result;
            }
            catch { }
        }

        private static string FormatReaderSummary(string prefix, int antCount, int[] activeAntennas, int[] powers, string version)
        {
            var parts = new List<string> { prefix };
            if (antCount > 0)
                parts.Add(antCount + " antenna port(s) detected");

            if (activeAntennas != null && activeAntennas.Length > 0)
            {
                var labels = activeAntennas.Select(ant =>
                {
                    if (powers != null && ant >= 1 && ant <= powers.Length)
                        return "ANT" + ant + " (" + powers[ant - 1] + " dBm)";
                    return "ANT" + ant;
                });
                parts.Add("Active: " + string.Join(", ", labels));
            }

            if (!string.IsNullOrWhiteSpace(version))
                parts.Add(version);

            return string.Join(" | ", parts);
        }

        public void Start(BridgeConfig config)
        {
            if (_isRunning)
                throw new InvalidOperationException("Bridge is already listening.");

            BridgeConfig.ValidateForDelivery(config);
            _config = config;
            _batchEndpointUnsupported = false;
            Interlocked.Exchange(ref _lastTagReadTicks, 0);
            _lastCompactionTick = Stopwatch.GetTimestamp();
            Volatile.Write(ref _spoolWriteQueuedCount, 0);
            InitializeSpoolPaths(config);
            LoadPendingSpoolEvents();
            RefreshDeadLetterCount();
            AnchorMonotonicClock();
            _stopSource = new CancellationTokenSource();
            SetHealth(BridgeHealthState.Connecting, "Connecting to VF-787P…");

            try
            {
                ConnectReaderPipeline();
                _isRunning = true;
                SetHealth(BridgeHealthState.Connected, "Listening on " + _config.ReaderIp + ":" + _config.ReaderPort);
                _spoolWriterTask = Task.Run(() => SpoolWriterLoop(_stopSource.Token));
                _senderTask = Task.Run(() => SendLoop(_stopSource.Token));
                _watchdogTask = Task.Run(() => WatchdogLoop(_stopSource.Token));
                _spoolSignal.Set();
                _queueSignal.Set();
                WriteLog("Listening on " + _config.ReaderIp + ":" + _config.ReaderPort + " | ANT " + string.Join(", ", _config.Antennas), false, BridgeLogCategory.Reader);
            }
            catch
            {
                Stop();
                throw;
            }
        }

        private void AnchorMonotonicClock()
        {
            _anchorStopwatchTicks = Stopwatch.GetTimestamp();
            _anchorUtcFileTime = GetPreciseUtcFileTime();
            _lastDriftWarnTick = _anchorStopwatchTicks;
        }

        private void ConnectReaderPipeline()
        {
            lock (_readerLock)
            {
                DisconnectReaderLocked();
                var reader = new NetVupReader(_config.ReaderIp, _config.ReaderPort, transport_protocol.tcp);
                var connectionResult = reader.Connect();
                if (!connectionResult.Success)
                {
                    TryDisconnect(reader);
                    throw new InvalidOperationException(FormatReaderConnectionError(_config.ReaderIp, _config.ReaderPort, connectionResult.Message));
                }

                var commandModeResult = reader.SetWorkMode(work_mode.command_mode);
                if (!commandModeResult.Success)
                {
                    TryDisconnect(reader);
                    throw new InvalidOperationException("Could not enter command mode: " + commandModeResult.Message);
                }

                string version;
                int antCount;
                int[] powers;
                ReadReaderCapabilities(reader, out version, out antCount, out powers);
                _readerVersion = version;
                _detectedAntennaPorts = antCount;
                _antennaPowersDbm = powers;
                if (antCount > 0)
                {
                    foreach (var ant in _config.Antennas)
                    {
                        if (ant > antCount)
                        {
                            TryDisconnect(reader);
                            throw new InvalidOperationException("Selected antenna ANT" + ant + " exceeds the reader's " + antCount + " detected antenna port(s).");
                        }
                    }
                }

                var antennaResult = reader.SetInventoryAnts(_config.Antennas);
                if (!antennaResult.Success)
                {
                    TryDisconnect(reader);
                    throw new InvalidOperationException("Could not select antennas: " + antennaResult.Message);
                }

                var modeResult = reader.SetWorkMode(work_mode.auto_mode);
                if (!modeResult.Success)
                {
                    TryDisconnect(reader);
                    throw new InvalidOperationException("Could not enter inventory mode: " + modeResult.Message);
                }

                _activeAutoOutputDelegate = item =>
                {
                    try
                    {
                        OnTagRead(item.Epc, item.Ant);
                    }
                    catch (Exception ex)
                    {
                        WriteLog("Reader callback error: " + ex.Message, true);
                    }
                };
                var listenerResult = reader.ListenAutoOutput(_activeAutoOutputDelegate);
                if (!listenerResult.Success)
                {
                    TryDisconnect(reader);
                    throw new InvalidOperationException("Could not listen for reader output: " + listenerResult.Message);
                }

                _reader = reader;
            }
        }

        private static string FormatReaderConnectionError(string ip, int port, string sdkMessage)
        {
            if (string.IsNullOrWhiteSpace(sdkMessage) || sdkMessage.IndexOf("-999", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return "Could not connect to VF-787P at " + ip + ":" + port + " (" + (string.IsNullOrWhiteSpace(sdkMessage) ? "unreachable" : sdkMessage) + "). Check Ethernet cable/power, set Windows Ethernet IPv4 to 192.168.0.10 (mask 255.255.255.0), and close any vendor demo app.";
            }
            return "Could not connect to VF-787P at " + ip + ":" + port + ": " + sdkMessage;
        }

        private static void TryDisconnect(VupReader reader)
        {
            if (reader == null) return;
            try { reader.StopListenAutoOutput(); } catch { }
            try { reader.SetWorkMode(work_mode.command_mode); } catch { }
            try { reader.Disconnect(); } catch { }
        }

        private void DisconnectReaderLocked()
        {
            if (_reader == null) return;
            try { _reader.StopListenAutoOutput(); }
            catch (Exception ex) { WriteLog("Reader stop warning: " + ex.Message, true); }
            try { _reader.SetWorkMode(work_mode.command_mode); }
            catch (Exception ex) { WriteLog("Reader mode reset warning: " + ex.Message, true); }
            try { _reader.Disconnect(); }
            catch (Exception ex) { WriteLog("Reader disconnect warning: " + ex.Message, true); }
            _reader = null;
            _activeAutoOutputDelegate = null;
        }

        public void Stop()
        {
            var wasRunning = _isRunning;
            _isRunning = false;
            if (_stopSource != null) _stopSource.Cancel();
            _spoolSignal.Set();
            _queueSignal.Set();

            lock (_readerLock)
            {
                DisconnectReaderLocked();
            }
            if (_spoolWriterTask != null)
            {
                try { _spoolWriterTask.Wait(TimeSpan.FromSeconds(3)); }
                catch (AggregateException ex) { WriteLog("Spool drain warning: " + ex.Flatten().InnerException?.Message, true); }
                catch (Exception ex) { WriteLog("Spool drain warning: " + ex.Message, true); }
                _spoolWriterTask = null;
            }
            if (_senderTask != null)
            {
                try { _senderTask.Wait(TimeSpan.FromSeconds(3)); }
                catch (AggregateException ex) { WriteLog("Sender drain warning: " + ex.Flatten().InnerException?.Message, true); }
                catch (Exception ex) { WriteLog("Sender drain warning: " + ex.Message, true); }
                _senderTask = null;
            }
            if (_watchdogTask != null)
            {
                try { _watchdogTask.Wait(TimeSpan.FromSeconds(2)); }
                catch (AggregateException) { }
                catch (Exception) { }
                _watchdogTask = null;
            }
            if (_stopSource != null)
            {
                _stopSource.Dispose();
                _stopSource = null;
            }
            CompactRemainingSpoolOnStop();
            SetHealth(BridgeHealthState.Stopped, "Bridge stopped.");
            if (wasRunning) WriteLog("Bridge stopped.", false, BridgeLogCategory.Reader);
        }

        private void CompactRemainingSpoolOnStop()
        {
            if (string.IsNullOrEmpty(_spoolPath)) return;
            BridgeEvent[] snapshot = null;
            lock (_queueLock)
            {
                if (_ackedSinceCompaction > 0)
                {
                    snapshot = _pendingEvents.ToArray();
                    _ackedSinceCompaction = 0;
                    _lastCompactionTick = Stopwatch.GetTimestamp();
                }
            }
            if (snapshot == null) return;
            lock (_spoolFileLock)
            {
                try
                {
                    CompactSpoolLocked(GetThreadJson(), snapshot);
                }
                catch (Exception ex)
                {
                    WriteLog("Final spool compaction warning: " + ex.Message, true);
                }
            }
        }

        private void WatchdogLoop(CancellationToken stopToken)
        {
            var missedPings = 0;
            while (!stopToken.IsCancellationRequested && _isRunning)
            {
                if (stopToken.WaitHandle.WaitOne(8000)) break;
                if (!_isRunning || stopToken.IsCancellationRequested) break;

                var lastReadTick = Interlocked.Read(ref _lastTagReadTicks);
                if (lastReadTick > 0 && (Stopwatch.GetTimestamp() - lastReadTick) / (double)Stopwatch.Frequency < ActiveReadWatchdogGraceSeconds)
                {
                    missedPings = 0;
                    continue;
                }

                bool reachable = PingReader(_config.ReaderIp, 1500);
                if (reachable && missedPings == 0)
                    continue;

                if (!reachable)
                {
                    missedPings += 1;
                    if (missedPings < 2) continue;

                    SetHealth(BridgeHealthState.Reconnecting, "Reader connection lost. Waiting for Ethernet link…");
                    WriteLog("VF-787P unreachable at " + _config.ReaderIp + "; attempting automatic reconnect…", false, BridgeLogCategory.Warning);
                    lock (_readerLock) { DisconnectReaderLocked(); }
                }

                var attempt = 0;
                while (_isRunning && !stopToken.IsCancellationRequested)
                {
                    attempt += 1;
                    var delayMs = Math.Min(15000, 1000 * (1 << Math.Min(4, attempt - 1)));
                    if (PingReader(_config.ReaderIp, 1500))
                    {
                        try
                        {
                            ConnectReaderPipeline();
                            missedPings = 0;
                            SetHealth(BridgeHealthState.Connected, "Reconnected to VF-787P at " + _config.ReaderIp + ":" + _config.ReaderPort);
                            WriteLog("Reconnected to VF-787P reader.", false, BridgeLogCategory.Reader);
                            break;
                        }
                        catch (Exception ex)
                        {
                            WriteLog("Reconnect attempt " + attempt + " failed: " + ex.Message, true);
                        }
                    }
                    if (stopToken.WaitHandle.WaitOne(delayMs)) break;
                }
            }
        }

        private static bool PingReader(string hostOrIp, int timeoutMs)
        {
            if (string.IsNullOrWhiteSpace(hostOrIp)) return false;
            try
            {
                using (var ping = new Ping())
                {
                    var reply = ping.Send(hostOrIp.Trim(), timeoutMs);
                    return reply != null && reply.Status == IPStatus.Success;
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool IsValidHexEpc(string epc)
        {
            if (string.IsNullOrEmpty(epc) || epc.Length < 8 || epc.Length > 128)
                return false;
            for (var i = 0; i < epc.Length; i++)
            {
                var c = epc[i];
                var isHex = (c >= '0' && c <= '9') || (c >= 'A' && c <= 'F');
                if (!isHex) return false;
            }
            return true;
        }

        private void OnTagRead(string rawEpc, int antenna)
        {
            if (!_isRunning || string.IsNullOrWhiteSpace(rawEpc)) return;
            var epc = rawEpc.Trim().ToUpperInvariant();
            if (!IsValidHexEpc(epc)) return;

            var monotonic = Stopwatch.GetTimestamp();
            Interlocked.Exchange(ref _lastTagReadTicks, monotonic);

            var config = _config;
            var dedupeMs = config != null ? config.DedupeMilliseconds : 4000;
            var dedupeAcross = config == null || config.DedupeAcrossAntennas;
            var key = dedupeAcross ? epc : (epc + "|" + antenna);
            lock (_dedupeLock)
            {
                long last;
                if (_lastSeen.TryGetValue(key, out last) && (monotonic - last) * 1000.0 / Stopwatch.Frequency < dedupeMs)
                    return;
                _lastSeen[key] = monotonic;
            }

            var elapsed100Ns = (long)Math.Round(((double)(monotonic - _anchorStopwatchTicks) * 10_000_000.0) / Stopwatch.Frequency);
            var monotonicFileTime = _anchorUtcFileTime + elapsed100Ns;
            var monotonicUtc = DateTime.FromFileTimeUtc(monotonicFileTime);

            // Diagnostic clock-drift check without ever stepping race crossing timestamps backward.
            var wallFileTime = GetPreciseUtcFileTime();
            var driftMs = Math.Abs((wallFileTime - monotonicFileTime) / 10000.0);
            if (driftMs > 250.0 && (monotonic - Interlocked.Read(ref _lastDriftWarnTick)) / (double)Stopwatch.Frequency >= 60.0)
            {
                Interlocked.Exchange(ref _lastDriftWarnTick, monotonic);
                WriteLog("Windows system clock drifted by " + Math.Round(driftMs) + " ms; monotonic bridge clock retained.", false, BridgeLogCategory.Warning);
            }

            var sequence = Interlocked.Increment(ref _readSequence);

            var read = new BridgeEvent
            {
                Id = Guid.NewGuid().ToString("N"),
                Epc = epc,
                Antenna = antenna,
                Timestamp = monotonicUtc.ToString("O"),
                ReaderSequence = sequence,
                MonotonicTicks = monotonic.ToString(CultureInfo.InvariantCulture),
                MonotonicFrequency = Stopwatch.Frequency.ToString(CultureInfo.InvariantCulture),
                ClockSource = "bridge-monotonic-precise"
            };

            BridgeEvent dropped = null;
            lock (_queueLock)
            {
                if (_pendingEvents.Count >= MaxSpoolQueuedEvents)
                {
                    dropped = _pendingEvents.Dequeue();
                }
                _pendingEvents.Enqueue(read);
                Volatile.Write(ref _pendingCount, _pendingEvents.Count);
            }
            if (dropped != null)
            {
                AppendDeadLetterLine(dropped, "spool_capacity_overflow");
            }

            _spoolWriteQueue.Enqueue(read);
            Interlocked.Increment(ref _spoolWriteQueuedCount);
            _spoolSignal.Set();
            _queueSignal.Set();
            WriteLog("EPC " + epc, false, BridgeLogCategory.Scan, antenna);
            RaiseTagRead(read);
        }

        /// <summary>
        /// Clears the in-memory duplicate guard right before a wave gun start so
        /// front-row runners standing near ANT1-ANT4 are never suppressed at the horn.
        /// </summary>
        public int ResetDedupeCache()
        {
            int cleared;
            lock (_dedupeLock)
            {
                cleared = _lastSeen.Count;
                _lastSeen.Clear();
            }
            WriteLog("Cleared duplicate guard cache (" + cleared + " tag(s)); ready for wave start.");
            return cleared;
        }

        private void SpoolWriterLoop(CancellationToken stopToken)
        {
            while (!stopToken.IsCancellationRequested || Volatile.Read(ref _spoolWriteQueuedCount) > 0 || !_spoolWriteQueue.IsEmpty)
            {
                if (!stopToken.IsCancellationRequested && _spoolWriteQueue.IsEmpty)
                {
                    _spoolSignal.WaitOne(SpoolFlushIntervalMs);
                }

                if (_spoolWriteQueue.IsEmpty)
                {
                    if (stopToken.IsCancellationRequested) break;
                    continue;
                }

                // Coalesce a brief burst before flushing once to disk so OnTagRead never blocks.
                if (!stopToken.IsCancellationRequested && Volatile.Read(ref _spoolWriteQueuedCount) < SpoolFlushBatchSize)
                {
                    stopToken.WaitHandle.WaitOne(SpoolFlushIntervalMs);
                }

                var batch = new List<BridgeEvent>(SpoolFlushBatchSize);
                BridgeEvent item;
                while (batch.Count < SpoolFlushBatchSize && _spoolWriteQueue.TryDequeue(out item))
                {
                    batch.Add(item);
                }

                if (batch.Count > 0)
                {
                    Interlocked.Add(ref _spoolWriteQueuedCount, -batch.Count);
                    AppendSpoolBatchDurable(batch);
                }
            }
        }

        private void SendLoop(CancellationToken stopToken)
        {
            var consecutiveFailures = 0;
            var lastPruneTick = Stopwatch.GetTimestamp();
            long lastWaitLogTick = 0;
            var wasWaitingForRace = false;
            while (!stopToken.IsCancellationRequested)
            {
                List<BridgeEvent> batch;
                lock (_queueLock)
                {
                    if (_pendingEvents.Count == 0)
                    {
                        batch = null;
                    }
                    else
                    {
                        var take = _batchEndpointUnsupported ? 1 : Math.Min(DeliveryBatchSize, _pendingEvents.Count);
                        batch = _pendingEvents.Take(take).ToList();
                    }
                }

                var nowTick = Stopwatch.GetTimestamp();
                if ((nowTick - lastPruneTick) / (double)Stopwatch.Frequency >= 60.0)
                {
                    lastPruneTick = nowTick;
                    lock (_dedupeLock) { PruneDedupeCacheLocked(nowTick); }
                }
                else
                {
                    lock (_dedupeLock)
                    {
                        if (_lastSeen.Count > 10000)
                        {
                            lastPruneTick = nowTick;
                            PruneDedupeCacheLocked(nowTick);
                        }
                    }
                }

                if (batch == null || batch.Count == 0)
                {
                    _queueSignal.WaitOne(500);
                    continue;
                }

                try
                {
                    string batchUrl = null;
                    var useBatch = !_batchEndpointUnsupported && batch.Count > 1 && TryResolveBatchEndpoint(_config.RacePulseEndpoint, out batchUrl);
                    var targetUrl = useBatch ? batchUrl : _config.RacePulseEndpoint;
                    var json = GetThreadJson();
                    var payload = useBatch
                        ? json.Serialize(new { events = batch.Select(ToWireEvent).ToArray() })
                        : json.Serialize(ToWireEvent(batch[0]));

                    int statusCode;
                    string responseBody;
                    int retryAfterSeconds;
                    PostSignedPayload(targetUrl, payload, stopToken, out statusCode, out responseBody, out retryAfterSeconds);

                    if (statusCode >= 200 && statusCode < 300)
                    {
                        consecutiveFailures = 0;
                        wasWaitingForRace = false;
                        lastWaitLogTick = 0;
                        var delivered = useBatch ? batch : new List<BridgeEvent> { batch[0] };
                        MarkDeliveredAndCompactIfNeeded(delivered);
                        SetHealth(BridgeHealthState.Connected, "Connected");
                        WriteLog("Sent " + delivered.Count + " scan(s) to RacePulse.", false, BridgeLogCategory.Delivery);
                        continue;
                    }

                    if (useBatch && statusCode == 404)
                    {
                        _batchEndpointUnsupported = true;
                        WriteLog("Server does not expose /api/rfid-events/batch; falling back to single-event delivery.", false, BridgeLogCategory.Warning);
                        continue;
                    }

                    string serverCode;
                    string serverMessage;
                    TryParseServerError(responseBody, out serverCode, out serverMessage);

                    if (statusCode == 409 || (statusCode == 401 && string.Equals(serverCode, "bridge_race_unset", StringComparison.OrdinalIgnoreCase)))
                    {
                        consecutiveFailures = 0;
                        var pendingNow = PendingCount;
                        var waitDetail = "Open a race in Timing Console or set Active Race ID (" + pendingNow + " queued)";
                        SetHealth(BridgeHealthState.WaitingForRace, waitDetail);
                        var waitNowTick = Stopwatch.GetTimestamp();
                        var secondsSinceWaitLog = (waitNowTick - lastWaitLogTick) / (double)Stopwatch.Frequency;
                        if (!wasWaitingForRace || secondsSinceWaitLog >= 15.0)
                        {
                            wasWaitingForRace = true;
                            lastWaitLogTick = waitNowTick;
                            WriteLog("Waiting for an active race (" + pendingNow + " scan(s) queued in spool). Open a race in Timing Console or enter Active Race ID.", false, BridgeLogCategory.Warning);
                        }
                        stopToken.WaitHandle.WaitOne(3000);
                        continue;
                    }

                    // Auth/race-binding errors must NEVER dead-letter runner crossings!
                    if (statusCode == 401 || statusCode == 403 || statusCode == 404)
                    {
                        wasWaitingForRace = false;
                        consecutiveFailures += 1;
                        var hint = statusCode == 404
                            ? "Endpoint not found (HTTP 404) at " + targetUrl + ". Check RacePulse API URL. Scans kept in spool."
                            : DescribeAuthRejection(statusCode, serverCode, serverMessage);
                        SetHealth(statusCode == 404 ? BridgeHealthState.EndpointError : BridgeHealthState.AuthError, hint);
                        WriteLog(hint, true, BridgeLogCategory.Error);
                        var authDelayMs = Math.Min(30000, 1500 * (1 << Math.Min(4, consecutiveFailures - 1)));
                        stopToken.WaitHandle.WaitOne(authDelayMs);
                        continue;
                    }

                    if (statusCode == 429)
                    {
                        wasWaitingForRace = false;
                        consecutiveFailures += 1;
                        var waitSeconds = Math.Max(5, retryAfterSeconds > 0 ? retryAfterSeconds : Math.Min(60, 5 * consecutiveFailures));
                        var pendingNow = PendingCount;
                        var rateHint = "Rate limited by RacePulse (HTTP 429). Waiting " + waitSeconds + "s before retrying " + pendingNow + " queued scan(s).";
                        SetHealth(BridgeHealthState.EndpointError, rateHint);
                        WriteLog(rateHint, true, BridgeLogCategory.Warning);
                        stopToken.WaitHandle.WaitOne(waitSeconds * 1000);
                        continue;
                    }

                    // Bad payload (400/422): if batch had multiple items, isolate to single-event mode before dead-lettering.
                    if ((statusCode == 400 || statusCode == 422) && useBatch)
                    {
                        var singleFailed = 0;
                        foreach (var item in batch)
                        {
                            int singleStatus;
                            string singleBody;
                            int singleRetryAfter;
                            PostSignedPayload(_config.RacePulseEndpoint, json.Serialize(ToWireEvent(item)), stopToken, out singleStatus, out singleBody, out singleRetryAfter);
                            if (singleStatus >= 200 && singleStatus < 300)
                            {
                                MarkDeliveredAndCompactIfNeeded(new List<BridgeEvent> { item });
                            }
                            else if (singleStatus == 400 || singleStatus == 422)
                            {
                                singleFailed += 1;
                                MarkDeliveredAndCompactIfNeeded(new List<BridgeEvent> { item });
                                AppendDeadLetterLine(item, "HTTP_" + singleStatus + (string.IsNullOrWhiteSpace(singleBody) ? "" : ": " + singleBody.Trim()));
                            }
                            else
                            {
                                throw new InvalidOperationException("RacePulse returned HTTP " + singleStatus + (string.IsNullOrWhiteSpace(singleBody) ? "" : ": " + singleBody.Trim()));
                            }
                        }
                        if (singleFailed > 0)
                            WriteLog("Quarantined " + singleFailed + " malformed scan(s) to dead-letter.", true, BridgeLogCategory.Error);
                        consecutiveFailures = 0;
                        continue;
                    }

                    if (statusCode == 400 || statusCode == 422)
                    {
                        consecutiveFailures = 0;
                        MarkDeliveredAndCompactIfNeeded(new List<BridgeEvent> { batch[0] });
                        AppendDeadLetterLine(batch[0], "HTTP_" + statusCode + (string.IsNullOrWhiteSpace(responseBody) ? "" : ": " + responseBody.Trim()));
                        WriteLog("Moved malformed scan to dead-letter (HTTP " + statusCode + ").", true, BridgeLogCategory.Error);
                        continue;
                    }

                    throw new InvalidOperationException("RacePulse returned HTTP " + statusCode + (string.IsNullOrWhiteSpace(serverMessage) ? "" : ": " + serverMessage));
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    wasWaitingForRace = false;
                    consecutiveFailures += 1;
                    var baseDelayMs = Math.Min(30000, 1000 * (1 << Math.Min(5, consecutiveFailures - 1)));
                    int jitterMs;
                    lock (_jitter) { jitterMs = _jitter.Next(0, 350); }
                    var detail = ExtractRootExceptionMessage(ex);
                    var msg = "Cannot reach RacePulse API at " + _config.RacePulseEndpoint + ": " + detail + ". Start local RacePulse or check the URL. Scans stay queued.";
                    SetHealth(BridgeHealthState.EndpointError, msg);
                    WriteLog(msg, true, BridgeLogCategory.Error);
                    stopToken.WaitHandle.WaitOne(baseDelayMs + jitterMs);
                }
            }
        }

        private static string ExtractRootExceptionMessage(Exception ex)
        {
            var current = ex;
            while (current.InnerException != null)
                current = current.InnerException;
            return string.IsNullOrWhiteSpace(current.Message) ? ex.Message : current.Message;
        }

        private static void TryParseServerError(string responseBody, out string code, out string message)
        {
            code = "";
            message = "";
            if (string.IsNullOrWhiteSpace(responseBody)) return;
            try
            {
                var parsed = GetThreadJson().Deserialize<Dictionary<string, object>>(responseBody);
                if (parsed == null) return;
                object val;
                if (parsed.TryGetValue("code", out val) && val != null)
                    code = val.ToString();
                if (parsed.TryGetValue("error", out val) && val != null)
                    message = val.ToString();
            }
            catch
            {
                // Non-JSON response body.
            }
        }

        private static string DescribeAuthRejection(int statusCode, string code, string serverMessage)
        {
            switch ((code ?? "").Trim().ToLowerInvariant())
            {
                case "bridge_unconfigured":
                    return "Local RacePulse server has no Bridge Key loaded (HTTP " + statusCode + "). Click Start local RacePulse to sync the key.";
                case "invalid_signature":
                case "invalid_bridge_key":
                    return "Bridge Key mismatch between Timing Station and RacePulse server (HTTP " + statusCode + "). Restart local RacePulse from this app to resync keys.";
                case "timestamp_skew":
                    return "Clock skew rejected by RacePulse (HTTP " + statusCode + "). Sync Windows date/time and retry.";
                case "nonce_replayed":
                    return "Duplicate request nonce rejected (HTTP " + statusCode + "). Retrying automatically.";
                default:
                    var suffix = string.IsNullOrWhiteSpace(serverMessage) ? "Check Bridge Key, Race ID, and clock sync." : serverMessage;
                    return "Bridge auth rejected (HTTP " + statusCode + "): " + suffix + " Scans kept in spool.";
            }
        }

        private static object ToWireEvent(BridgeEvent read)
        {
            return new
            {
                id = read.Id,
                epc = read.Epc,
                antenna = read.Antenna,
                timestamp = read.Timestamp,
                readerSequence = read.ReaderSequence,
                monotonicTicks = read.MonotonicTicks,
                monotonicFrequency = read.MonotonicFrequency,
                clockSource = read.ClockSource
            };
        }

        private static bool TryResolveBatchEndpoint(string endpoint, out string batchEndpoint)
        {
            batchEndpoint = null;
            if (string.IsNullOrWhiteSpace(endpoint)) return false;
            var trimmed = endpoint.Trim().TrimEnd('/');
            if (trimmed.EndsWith("/api/rfid-events", StringComparison.OrdinalIgnoreCase))
            {
                batchEndpoint = trimmed + "/batch";
                return true;
            }
            return false;
        }

        private void PostSignedPayload(string url, string payload, CancellationToken stopToken, out int statusCode, out string responseBody, out int retryAfterSeconds)
        {
            retryAfterSeconds = 0;
            var ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
            var nonce = Guid.NewGuid().ToString("N");
            var sigInput = ts + "." + nonce + "." + payload;
            string signature;
            using (var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(_config.BridgeKey)))
            {
                var hashBytes = hmac.ComputeHash(Encoding.UTF8.GetBytes(sigInput));
                signature = BitConverter.ToString(hashBytes).Replace("-", string.Empty).ToLowerInvariant();
            }
            var client = BridgeConfig.IsLocalOrPrivateUri(url) ? _localHttp : _http;
            using (var content = new StringContent(payload, Encoding.UTF8, "application/json"))
            using (var message = new HttpRequestMessage(HttpMethod.Post, url) { Content = content })
            {
                message.Headers.Add("X-RacePulse-Bridge-Timestamp", ts);
                message.Headers.Add("X-RacePulse-Bridge-Nonce", nonce);
                message.Headers.Add("X-RacePulse-Bridge-Signature", signature);
                using (var response = client.SendAsync(message, stopToken).GetAwaiter().GetResult())
                {
                    statusCode = (int)response.StatusCode;
                    if (response.Headers.RetryAfter != null)
                    {
                        if (response.Headers.RetryAfter.Delta.HasValue)
                            retryAfterSeconds = Math.Max(0, (int)Math.Ceiling(response.Headers.RetryAfter.Delta.Value.TotalSeconds));
                        else if (response.Headers.RetryAfter.Date.HasValue)
                            retryAfterSeconds = Math.Max(0, (int)Math.Ceiling((response.Headers.RetryAfter.Date.Value - DateTimeOffset.UtcNow).TotalSeconds));
                    }
                    responseBody = response.IsSuccessStatusCode ? string.Empty : response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                }
            }
        }

        public int ClearPendingSpool(string spoolDirectory = null)
        {
            if (_isRunning)
                throw new InvalidOperationException("Stop the RFID bridge before clearing queued scans.");

            var baseDir = ResolveSpoolDirectory(spoolDirectory);
            var spoolPath = !string.IsNullOrEmpty(_spoolPath) ? _spoolPath : Path.Combine(baseDir, "spool.ndjson");
            var ackPath = !string.IsNullOrEmpty(_ackPath) ? _ackPath : Path.Combine(baseDir, "spool.ack");
            var cleared = 0;

            lock (_queueLock)
            {
                cleared = _pendingEvents.Count;
                _pendingEvents.Clear();
                Volatile.Write(ref _pendingCount, 0);
                _ackedSinceCompaction = 0;
                lock (_spoolFileLock)
                {
                    if (cleared == 0 && File.Exists(spoolPath))
                    {
                        try { cleared = File.ReadLines(spoolPath, Encoding.UTF8).Count(l => !string.IsNullOrWhiteSpace(l)); }
                        catch { }
                    }
                    if (File.Exists(spoolPath))
                        File.WriteAllText(spoolPath, string.Empty, Encoding.UTF8);
                    if (File.Exists(ackPath))
                        File.WriteAllText(ackPath, string.Empty, Encoding.UTF8);
                }
            }

            WriteLog("Cleared " + cleared + " queued scan(s) from local spool.", false, BridgeLogCategory.System);
            NotifyHealth("Cleared queued scans.");
            return cleared;
        }

        public int ReplayDeadLetter()
        {
            if (string.IsNullOrEmpty(_deadLetterPath) || !File.Exists(_deadLetterPath)) return 0;
            var replayed = new List<BridgeEvent>();
            var json = GetThreadJson();

            lock (_queueLock)
            {
                lock (_spoolFileLock)
                {
                    try
                    {
                        var lines = File.ReadAllLines(_deadLetterPath, Encoding.UTF8);
                        foreach (var line in lines)
                        {
                            if (string.IsNullOrWhiteSpace(line)) continue;
                            try
                            {
                                var wrapper = json.Deserialize<Dictionary<string, object>>(line);
                                if (wrapper == null || !wrapper.ContainsKey("ev")) continue;
                                var evJson = json.Serialize(wrapper["ev"]);
                                var ev = json.Deserialize<BridgeEvent>(evJson);
                                if (ev != null && !string.IsNullOrWhiteSpace(ev.Epc))
                                {
                                    if (string.IsNullOrWhiteSpace(ev.Id)) ev.Id = Guid.NewGuid().ToString("N");
                                    replayed.Add(ev);
                                }
                            }
                            catch (Exception ex)
                            {
                                WriteLog("Skipped corrupt dead-letter record: " + ex.Message, true);
                            }
                        }
                        if (replayed.Count > 0)
                        {
                            foreach (var ev in replayed)
                            {
                                _pendingEvents.Enqueue(ev);
                                AppendLineDurable(_spoolPath, json.Serialize(ev));
                            }
                            Volatile.Write(ref _pendingCount, _pendingEvents.Count);
                            File.WriteAllText(_deadLetterPath, string.Empty, Encoding.UTF8);
                            Volatile.Write(ref _deadLetterCount, 0);
                        }
                    }
                    catch (Exception ex)
                    {
                        WriteLog("Dead-letter replay failed: " + ex.Message, true);
                        return 0;
                    }
                }
            }

            if (replayed.Count > 0)
            {
                _queueSignal.Set();
                WriteLog("Re-queued " + replayed.Count + " scan(s) from dead-letter.");
                NotifyHealth();
            }
            return replayed.Count;
        }

        private void PruneDedupeCacheLocked(long monotonicNow)
        {
            _staleKeysBuffer.Clear();
            var staleTicks = (long)(600.0 * Stopwatch.Frequency);
            foreach (var entry in _lastSeen)
            {
                if (monotonicNow - entry.Value > staleTicks)
                    _staleKeysBuffer.Add(entry.Key);
            }
            for (var i = 0; i < _staleKeysBuffer.Count; i++)
                _lastSeen.Remove(_staleKeysBuffer[i]);
            _staleKeysBuffer.Clear();
        }

        private static string ResolveSpoolDirectory(string spoolDirectory)
        {
            return !string.IsNullOrWhiteSpace(spoolDirectory)
                ? spoolDirectory.Trim()
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RacePulseRfidBridge", "spool");
        }

        private void InitializeSpoolPaths(BridgeConfig config)
        {
            var baseDir = ResolveSpoolDirectory(config != null ? config.SpoolDirectory : null);
            Directory.CreateDirectory(baseDir);
            _spoolPath = Path.Combine(baseDir, "spool.ndjson");
            _ackPath = Path.Combine(baseDir, "spool.ack");
            _deadLetterPath = Path.Combine(baseDir, "dead-letter.ndjson");
        }

        private void LoadPendingSpoolEvents()
        {
            if (string.IsNullOrEmpty(_spoolPath) || !File.Exists(_spoolPath))
            {
                Volatile.Write(ref _pendingCount, 0);
                return;
            }
            var json = GetThreadJson();
            BridgeEvent[] initialSnapshot = null;
            bool shouldCompact = false;
            lock (_queueLock)
            {
                _pendingEvents.Clear();
                var seenIds = new HashSet<string>(StringComparer.Ordinal);
                lock (_spoolFileLock)
                {
                    var ackedIds = new HashSet<string>(StringComparer.Ordinal);
                    if (!string.IsNullOrEmpty(_ackPath) && File.Exists(_ackPath))
                    {
                        foreach (var ackLine in File.ReadAllLines(_ackPath, Encoding.UTF8))
                        {
                            var trimmed = ackLine.Trim();
                            if (!string.IsNullOrEmpty(trimmed)) ackedIds.Add(trimmed);
                        }
                    }

                    long maxSeq = 0;
                    foreach (var line in File.ReadAllLines(_spoolPath, Encoding.UTF8))
                    {
                        if (string.IsNullOrWhiteSpace(line)) continue;
                        try
                        {
                            var ev = json.Deserialize<BridgeEvent>(line);
                            if (ev != null && !string.IsNullOrWhiteSpace(ev.Epc))
                            {
                                if (ev.ReaderSequence > maxSeq) maxSeq = ev.ReaderSequence;
                                if (!string.IsNullOrEmpty(ev.Id))
                                {
                                    if (ackedIds.Contains(ev.Id) || !seenIds.Add(ev.Id)) continue;
                                }
                                _pendingEvents.Enqueue(ev);
                            }
                        }
                        catch (Exception ex)
                        {
                            WriteLog("Skipped corrupt spool record: " + ex.Message, true);
                        }
                    }
                    _readSequence = Math.Max(_readSequence, maxSeq);
                    Volatile.Write(ref _pendingCount, _pendingEvents.Count);
                    if (ackedIds.Count > 0)
                    {
                        shouldCompact = true;
                        initialSnapshot = _pendingEvents.ToArray();
                    }
                    if (shouldCompact && initialSnapshot != null)
                    {
                        CompactSpoolLocked(json, initialSnapshot);
                    }
                }
                if (_pendingEvents.Count > 0)
                    WriteLog("Recovered " + _pendingEvents.Count + " pending RFID scan(s) from spool.");
            }
        }

        private void RefreshDeadLetterCount()
        {
            if (string.IsNullOrEmpty(_deadLetterPath) || !File.Exists(_deadLetterPath))
            {
                Volatile.Write(ref _deadLetterCount, 0);
                return;
            }
            lock (_spoolFileLock)
            {
                try
                {
                    var count = File.ReadLines(_deadLetterPath, Encoding.UTF8).Count(l => !string.IsNullOrWhiteSpace(l));
                    Volatile.Write(ref _deadLetterCount, count);
                }
                catch
                {
                    Volatile.Write(ref _deadLetterCount, 0);
                }
            }
        }

        private void AppendSpoolBatchDurable(List<BridgeEvent> batch)
        {
            if (string.IsNullOrEmpty(_spoolPath) || batch == null || batch.Count == 0) return;
            var json = GetThreadJson();
            var sb = new StringBuilder(batch.Count * 240);
            foreach (var read in batch)
            {
                sb.AppendLine(json.Serialize(read));
            }
            var bytes = Encoding.UTF8.GetBytes(sb.ToString());
            lock (_spoolFileLock)
            {
                try
                {
                    using (var fs = new FileStream(_spoolPath, FileMode.Append, FileAccess.Write, FileShare.Read))
                    {
                        fs.Write(bytes, 0, bytes.Length);
                        fs.Flush(true);
                    }
                }
                catch (Exception ex)
                {
                    WriteLog("Could not persist scan batch to spool: " + ex.Message, true);
                }
            }
        }

        private void AppendDeadLetterLine(BridgeEvent read, string reason)
        {
            if (string.IsNullOrEmpty(_deadLetterPath)) return;
            var serialized = GetThreadJson().Serialize(new { failedAt = DateTime.UtcNow.ToString("O"), reason = reason, ev = read });
            lock (_spoolFileLock)
            {
                try
                {
                    AppendLineDurable(_deadLetterPath, serialized);
                    Interlocked.Increment(ref _deadLetterCount);
                }
                catch (Exception ex)
                {
                    WriteLog("Could not persist dead-letter scan: " + ex.Message, true);
                }
            }
            NotifyHealth();
        }

        private static void AppendLineDurable(string filePath, string line)
        {
            var bytes = Encoding.UTF8.GetBytes(line + Environment.NewLine);
            using (var fs = new FileStream(filePath, FileMode.Append, FileAccess.Write, FileShare.Read))
            {
                fs.Write(bytes, 0, bytes.Length);
                fs.Flush(true);
            }
        }

        private void MarkDeliveredAndCompactIfNeeded(List<BridgeEvent> delivered)
        {
            if (delivered == null || delivered.Count == 0) return;
            var deliveredIds = new HashSet<string>(delivered.Select(d => d.Id), StringComparer.Ordinal);
            var json = GetThreadJson();

            BridgeEvent[] compactSnapshot = null;
            lock (_queueLock)
            {
                while (_pendingEvents.Count > 0 && deliveredIds.Contains(_pendingEvents.Peek().Id))
                {
                    _pendingEvents.Dequeue();
                }
                var pendingAfter = _pendingEvents.Count;
                Volatile.Write(ref _pendingCount, pendingAfter);

                if (string.IsNullOrEmpty(_spoolPath)) return;

                _ackedSinceCompaction += delivered.Count;
                var nowTick = Stopwatch.GetTimestamp();
                var elapsedSinceCompactSec = (nowTick - _lastCompactionTick) / (double)Stopwatch.Frequency;
                if (_ackedSinceCompaction >= AckCompactionThreshold ||
                    (pendingAfter == 0 && _ackedSinceCompaction > 0 && elapsedSinceCompactSec >= IdleCompactionIntervalSeconds))
                {
                    compactSnapshot = _pendingEvents.ToArray();
                    _ackedSinceCompaction = 0;
                    _lastCompactionTick = nowTick;
                }
            }

            lock (_spoolFileLock)
            {
                try
                {
                    if (compactSnapshot != null)
                    {
                        CompactSpoolLocked(json, compactSnapshot);
                    }
                    else
                    {
                        AppendAckIdsLocked(delivered);
                    }
                }
                catch (Exception ex)
                {
                    if (compactSnapshot != null)
                    {
                        try { AppendAckIdsLocked(delivered); } catch { }
                    }
                    WriteLog("Could not update spool state: " + ex.Message, true);
                }
            }
        }

        private void AppendAckIdsLocked(List<BridgeEvent> delivered)
        {
            if (string.IsNullOrEmpty(_ackPath) || delivered == null || delivered.Count == 0) return;
            var ackPayload = string.Join(Environment.NewLine, delivered.Select(d => d.Id)) + Environment.NewLine;
            var ackBytes = Encoding.UTF8.GetBytes(ackPayload);
            using (var fs = new FileStream(_ackPath, FileMode.Append, FileAccess.Write, FileShare.Read))
            {
                fs.Write(ackBytes, 0, ackBytes.Length);
                fs.Flush(true);
            }
        }

        private static void ReplaceFileWithRetry(string tmpPath, string targetPath)
        {
            for (var attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    File.Copy(tmpPath, targetPath, true);
                    return;
                }
                catch (IOException) when (attempt < 4)
                {
                    Thread.Sleep(15 * (attempt + 1));
                }
                catch (UnauthorizedAccessException) when (attempt < 4)
                {
                    Thread.Sleep(15 * (attempt + 1));
                }
            }
        }

        private void CompactSpoolLocked(JavaScriptSerializer json, BridgeEvent[] snapshot)
        {
            var tmpPath = _spoolPath + ".tmp";
            var lines = snapshot.Select(ev => json.Serialize(ev));
            File.WriteAllLines(tmpPath, lines, Encoding.UTF8);
            ReplaceFileWithRetry(tmpPath, _spoolPath);
            try { File.Delete(tmpPath); } catch { }
            if (!string.IsNullOrEmpty(_ackPath))
                File.WriteAllText(_ackPath, string.Empty, Encoding.UTF8);
        }

        private void SetHealth(BridgeHealthState state, string detail)
        {
            _healthState = state;
            NotifyHealth(detail);
        }

        private void NotifyHealth(string detail = "")
        {
            var handler = HealthChanged;
            if (handler == null) return;

            var state = _healthState;
            var pending = PendingCount;
            var hasPending = pending > 0;
            var deadLetter = DeadLetterCount;
            var nowTick = Stopwatch.GetTimestamp();

            if (state == BridgeHealthState.Connected &&
                _lastNotifiedHealthState == BridgeHealthState.Connected &&
                hasPending == _lastNotifiedHadPending &&
                deadLetter == _lastNotifiedDeadLetter &&
                (nowTick - _lastHealthNotifyTick) * 1000.0 / Stopwatch.Frequency < 500.0)
            {
                return;
            }

            _lastNotifiedHealthState = state;
            _lastNotifiedHadPending = hasPending;
            _lastNotifiedDeadLetter = deadLetter;
            _lastHealthNotifyTick = nowTick;

            handler(this, new BridgeHealthEventArgs(state, detail, pending, deadLetter));
        }

        private void WriteLog(string message, bool isError = false, BridgeLogCategory? category = null, int antenna = 0)
        {
            var resolvedCategory = category ?? (isError ? BridgeLogCategory.Error : BridgeLogCategory.System);
            var handler = LogReceived;
            if (handler != null) handler(this, new BridgeLogEventArgs(message, resolvedCategory, antenna));
        }

        private void RaiseTagRead(BridgeEvent read)
        {
            var handler = TagRead;
            if (handler != null) handler(this, new TagReadEventArgs(read));
        }

        public void Dispose()
        {
            Stop();
            _http.Dispose();
            _localHttp.Dispose();
            _queueSignal.Dispose();
            _spoolSignal.Dispose();
        }
    }
}
