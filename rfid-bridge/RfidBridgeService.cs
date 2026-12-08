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
        private const int MaxSpoolQueuedEvents = 150000;
        private const int DeliveryBatchSize = 500;
        private const int SpoolFlushBatchSize = 100;
        private const int SpoolFlushIntervalMs = 40;
        private const int AckCompactionThreshold = 25000;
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

        private struct SpoolWriteItem
        {
            public BridgeEvent Event;
            public long Generation;
        }

        private readonly HttpClient _http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        private readonly HttpClient _localHttp = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(15) };
        private readonly HttpClient _testHttp = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromMilliseconds(900) };
        private readonly object _queueLock = new object();
        private readonly Queue<BridgeEvent> _pendingEvents = new Queue<BridgeEvent>();
        private readonly ConcurrentQueue<SpoolWriteItem> _spoolWriteQueue = new ConcurrentQueue<SpoolWriteItem>();
        private readonly ConcurrentQueue<TestChipReadEventArgs> _testEventQueue = new ConcurrentQueue<TestChipReadEventArgs>();
        private readonly object _spoolFileLock = new object();
        private readonly object _readerLock = new object();
        private readonly object _dedupeLock = new object();
        private readonly object _testFilterLock = new object();
        private readonly object _recentCrossingsLock = new object();
        private readonly AutoResetEvent _queueSignal = new AutoResetEvent(false);
        private readonly AutoResetEvent _spoolSignal = new AutoResetEvent(false);
        private readonly SemaphoreSlim _wakeSendSignal = new SemaphoreSlim(0, 1);
        private readonly HybridSignal _ingestSignal = new HybridSignal();
        private readonly HybridSignal _testEventSignal = new HybridSignal();
        private readonly ElasticSpscRing<RawTagSample> _ingestRing = new ElasticSpscRing<RawTagSample>(AdaptiveResourceManager.IdleRingCapacity);
        private readonly AdaptiveResourceManager _resourceManager = new AdaptiveResourceManager();
        private readonly CrossingWindowAggregator _crossingAggregator = new CrossingWindowAggregator(300, 600);
        private readonly Dictionary<string, long> _lastSeen = new Dictionary<string, long>(StringComparer.Ordinal);
        private readonly List<string> _staleKeysBuffer = new List<string>();
        private readonly HashSet<string> _testChipFilterSet = new HashSet<string>(StringComparer.Ordinal);
        private readonly CrossingDecisionRecord[] _recentCrossings = new CrossingDecisionRecord[64];
        private int _recentCrossingsHead;
        private int _recentCrossingsCount;
        private readonly Random _jitter = new Random();

        private long _readSequence;
        private long _queueGeneration;
        private long _anchorUtcFileTime;
        private long _anchorStopwatchTicks;
        private long _lastDriftWarnTick;
        private long _lastTagReadTicks;
        private long _lastCompactionTick;
        private long _lastHealthNotifyTick;
        private long _lastUsbMirrorTick;
        private int _pendingCount;
        private int _spoolWriteQueuedCount;
        private int _ackedSinceCompaction;
        private int _deadLetterCount;
        private int _detectedAntennaPorts;
        private int[] _antennaPowersDbm = new int[0];
        private string _readerVersion = "";
        private double _readerTempCelsius;
        private bool _batchEndpointUnsupported;
        private int _operatingMode = (int)BridgeOperatingMode.Standby;
        private int _crossingWindowEnabled;
        private int _rawReadsCurrentSecond;
        private int _rawReadsPerSecond;
        private long _testChipReadCount;
        private TestChipReadEventArgs _lastTestChipRead;
        private int _usbMirrorDirty;
        private string _lastUsbMirrorStatus = "Not configured";
        private string _lastUsbMirrorUtc = "";
        private string _lockedTestChipEpc = "";
        private int _ingestOsThreadId;
        private int _processorOsThreadId;
        private int _ioOsThreadId;
        private volatile bool _simulatedMode;
        private BridgeConfig _config;
        private string _spoolPath;
        private string _ackPath;
        private string _deadLetterPath;
        private VupReader _reader;
        private AutoOutputDelegate _activeAutoOutputDelegate;
        private CancellationTokenSource _stopSource;
        private Thread _processorThread;
        private Thread _spoolWriterThread;
        private Thread _senderThread;
        private Thread _testForwarderThread;
        private Task _watchdogTask;
        private volatile bool _isRunning;
        private int _disposed;
        private volatile BridgeHealthState _healthState = BridgeHealthState.Stopped;
        private BridgeHealthState _lastNotifiedHealthState = BridgeHealthState.Stopped;
        private bool _lastNotifiedHadPending;
        private int _lastNotifiedDeadLetter = -1;
        private string _lastHealthDetail = "";

        public event EventHandler<BridgeLogEventArgs> LogReceived;
        public event EventHandler<TagReadEventArgs> TagRead;
        public event EventHandler<BridgeHealthEventArgs> HealthChanged;
        public event EventHandler<TestChipReadEventArgs> TestChipRead;
        public event EventHandler<CrossingDecisionRecord> CrossingResolved;
        public event EventHandler<BridgeOperatingMode> OperatingModeChanged;

        public bool IsRunning { get { return _isRunning; } }
        public int DetectedAntennaPorts { get { return _detectedAntennaPorts; } }
        public int[] AntennaPowersDbm { get { return _antennaPowersDbm; } }
        public string ReaderVersion { get { return _readerVersion; } }
        public double ReaderTempCelsius { get { return _readerTempCelsius; } }
        public BridgeOperatingMode OperatingMode { get { return (BridgeOperatingMode)Volatile.Read(ref _operatingMode); } }
        public bool CrossingWindowEnabled { get { return Volatile.Read(ref _crossingWindowEnabled) != 0; } }
        public int RawReadsPerSecond { get { return Volatile.Read(ref _rawReadsPerSecond); } }
        public long TestChipReadCount { get { return Interlocked.Read(ref _testChipReadCount); } }
        public TestChipReadEventArgs LastTestChipRead { get { return Volatile.Read(ref _lastTestChipRead); } }
        public string LastUsbMirrorStatus { get { return _lastUsbMirrorStatus; } }
        public string LastUsbMirrorUtc { get { return _lastUsbMirrorUtc; } }
        public string LockedTestChipEpc { get { return _lockedTestChipEpc; } }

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
                double tempC;
                ReadReaderCapabilities(testReader, out version, out antCount, out powers, out tempC);
                _readerVersion = version;
                _detectedAntennaPorts = antCount;
                _antennaPowersDbm = powers;
                _readerTempCelsius = tempC;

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
                                ConfiguredAntennas = activeAntennas,
                                ReaderTempCelsius = tempC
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
                    ConfiguredAntennas = activeAntennas,
                    ReaderTempCelsius = tempC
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

        private static void ReadReaderCapabilities(VupReader reader, out string version, out int antCount, out int[] powers, out double tempCelsius)
        {
            version = "";
            antCount = 0;
            powers = new int[0];
            tempCelsius = 0.0;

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

            try
            {
                var tempRes = reader.GetReaderTemperature();
                if (tempRes != null && tempRes.Success)
                {
                    double parsed;
                    if (double.TryParse(Convert.ToString(tempRes.Result, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out parsed) && parsed > -20 && parsed < 140)
                        tempCelsius = parsed;
                }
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
            Start(config, BridgeOperatingMode.ArmedCapture);
        }

        public void Start(BridgeConfig config, BridgeOperatingMode initialMode)
        {
            StartCore(config, initialMode, false);
        }

        /// <summary>
        /// Starts the full multi-threaded bridge pipeline (SPSC rings, Crossing Window,
        /// Adaptive Resource Manager, WAL/USB spool, HTTP sender) without opening a physical
        /// VF-787P TCP connection. Used for automated tests and dry-run diagnostics.
        /// </summary>
        public void StartSimulated(BridgeConfig config, BridgeOperatingMode initialMode = BridgeOperatingMode.Standby)
        {
            StartCore(config, initialMode, true);
        }

        private void StartCore(BridgeConfig config, BridgeOperatingMode initialMode, bool simulated)
        {
            if (_isRunning)
                throw new InvalidOperationException("Bridge is already listening.");

            BridgeConfig.ValidateForDelivery(config);
            _config = config;
            _simulatedMode = simulated;
            _batchEndpointUnsupported = false;
            Volatile.Write(ref _operatingMode, (int)initialMode);
            Volatile.Write(ref _crossingWindowEnabled, config.CrossingWindowEnabled ? 1 : 0);
            _crossingAggregator.Configure(config.CrossingWindowMs, config.CrossingWindowMaxMs);
            UpdateTestChipFilter(config.LockedTestChipEpc, config.SavedTestChipEpcs);
            Interlocked.Exchange(ref _lastTagReadTicks, 0);
            Volatile.Write(ref _rawReadsCurrentSecond, 0);
            Volatile.Write(ref _rawReadsPerSecond, 0);
            _lastCompactionTick = Stopwatch.GetTimestamp();
            _lastUsbMirrorTick = _lastCompactionTick;
            Volatile.Write(ref _spoolWriteQueuedCount, 0);
            Volatile.Write(ref _usbMirrorDirty, 0);
            _lastUsbMirrorStatus = string.IsNullOrWhiteSpace(config.UsbMirrorDirectory) ? "Not configured" : "Ready (" + config.UsbMirrorDirectory.Trim() + ")";
            InitializeSpoolPaths(config);
            LoadPendingSpoolEvents();
            RefreshDeadLetterCount();
            AnchorMonotonicClock();
            _stopSource = new CancellationTokenSource();
            SetHealth(BridgeHealthState.Connecting, simulated ? "Starting simulated bridge..." : "Connecting to VF-787P...");

            try
            {
                if (!simulated)
                {
                    ConnectReaderPipeline();
                }

                _isRunning = true;
                var detail = simulated
                    ? "Simulated station (" + initialMode + ")"
                    : initialMode == BridgeOperatingMode.Standby
                        ? "Connected (Standby, RF idle)"
                        : "Listening on " + _config.ReaderIp + ":" + _config.ReaderPort;
                SetHealth(BridgeHealthState.Connected, detail);

                var token = _stopSource.Token;
                _processorThread = new Thread(() => ProcessorLoop(token))
                {
                    Name = "RacePulse-CrossingProcessor",
                    IsBackground = true,
                    Priority = ThreadPriority.AboveNormal
                };
                _spoolWriterThread = new Thread(() => SpoolWriterLoop(token))
                {
                    Name = "RacePulse-SpoolWriter",
                    IsBackground = true,
                    Priority = ThreadPriority.AboveNormal
                };
                _senderThread = new Thread(() => SendLoop(token))
                {
                    Name = "RacePulse-LanSender",
                    IsBackground = true,
                    Priority = ThreadPriority.AboveNormal
                };
                _testForwarderThread = new Thread(() => TestForwarderLoop(token))
                {
                    Name = "RacePulse-TestForwarder",
                    IsBackground = true,
                    Priority = ThreadPriority.Normal
                };

                _processorThread.Start();
                _spoolWriterThread.Start();
                _senderThread.Start();
                _testForwarderThread.Start();

                if (!simulated)
                {
                    _watchdogTask = Task.Run(() => WatchdogLoop(token));
                }

                _resourceManager.ApplyDynamicAllocation(
                    _config,
                    initialMode,
                    0,
                    _ingestRing.FillRatio,
                    PendingCount,
                    _ingestRing,
                    Volatile.Read(ref _processorOsThreadId),
                    Volatile.Read(ref _ioOsThreadId),
                    Volatile.Read(ref _ingestOsThreadId));

                _spoolSignal.Set();
                _queueSignal.Set();
                WakeSendLoopImmediate();
                RaiseOperatingModeChanged(initialMode);
                WriteLog("Station started (" + initialMode + ") | ANT " + string.Join(", ", _config.Antennas), false, BridgeLogCategory.Reader);
            }
            catch
            {
                Stop();
                throw;
            }
        }

        public void SetOperatingMode(BridgeOperatingMode mode)
        {
            var previous = (BridgeOperatingMode)Interlocked.Exchange(ref _operatingMode, (int)mode);
            if (!_isRunning)
            {
                RaiseOperatingModeChanged(mode);
                return;
            }

            if (previous != mode)
            {
                _crossingAggregator.Clear();
                if (!_simulatedMode)
                {
                    lock (_readerLock)
                    {
                        if (_reader != null)
                        {
                            try
                            {
                                var targetWorkMode = mode == BridgeOperatingMode.Standby
                                    ? work_mode.command_mode
                                    : work_mode.auto_mode;
                                _reader.SetWorkMode(targetWorkMode);
                            }
                            catch (Exception ex)
                            {
                                WriteLog("Could not switch reader RF mode: " + ex.Message, true, BridgeLogCategory.Warning);
                            }
                        }
                    }
                }

                _resourceManager.ApplyDynamicAllocation(
                    _config,
                    mode,
                    RawReadsPerSecond,
                    _ingestRing.FillRatio,
                    PendingCount,
                    _ingestRing,
                    Volatile.Read(ref _processorOsThreadId),
                    Volatile.Read(ref _ioOsThreadId),
                    Volatile.Read(ref _ingestOsThreadId));

                if (mode == BridgeOperatingMode.ArmedCapture)
                {
                    WakeSendLoopImmediate();
                    SetHealth(BridgeHealthState.Connected, "Live race capture active");
                }
                else if (mode == BridgeOperatingMode.AlignmentTest)
                {
                    SetHealth(BridgeHealthState.Connected, "Test chip alignment active (sandboxed)");
                }
                else
                {
                    SetHealth(BridgeHealthState.Connected, "Standby (reader idle)");
                }

                RaiseOperatingModeChanged(mode);
                WriteLog("Switched operating mode: " + previous + " -> " + mode, false, BridgeLogCategory.System);
            }
        }

        public void SetCrossingWindowEnabled(bool enabled, int windowMs = 300, int maxWindowMs = 600)
        {
            Volatile.Write(ref _crossingWindowEnabled, enabled ? 1 : 0);
            _crossingAggregator.Configure(windowMs, maxWindowMs);
            if (_config != null)
            {
                _config.CrossingWindowEnabled = enabled;
                _config.CrossingWindowMs = _crossingAggregator.WindowMs;
                _config.CrossingWindowMaxMs = _crossingAggregator.MaxWindowMs;
            }
            if (!enabled)
            {
                _crossingAggregator.Clear();
            }
            WriteLog("Crossing Window " + (enabled ? ("enabled (" + _crossingAggregator.WindowMs + " ms)") : "disabled (immediate mode)") + ".", false, BridgeLogCategory.System);
        }

        public void SetLockedTestChip(string epc)
        {
            var normalized = string.IsNullOrWhiteSpace(epc) ? "" : epc.Trim().ToUpperInvariant();
            _lockedTestChipEpc = normalized;
            if (_config != null) _config.LockedTestChipEpc = normalized;
            UpdateTestChipFilter(normalized, _config != null ? _config.SavedTestChipEpcs : null);
        }

        public void UpdateTestChipFilter(string lockedEpc, IEnumerable<string> savedEpcs)
        {
            lock (_testFilterLock)
            {
                _testChipFilterSet.Clear();
                if (!string.IsNullOrWhiteSpace(lockedEpc))
                {
                    var norm = lockedEpc.Trim().ToUpperInvariant();
                    _lockedTestChipEpc = norm;
                    _testChipFilterSet.Add(norm);
                }
                else
                {
                    _lockedTestChipEpc = "";
                }
                if (savedEpcs != null)
                {
                    foreach (var s in savedEpcs)
                    {
                        if (!string.IsNullOrWhiteSpace(s))
                            _testChipFilterSet.Add(s.Trim().ToUpperInvariant());
                    }
                }
            }
        }

        private bool IsFilteredTestChip(string normalizedEpc)
        {
            lock (_testFilterLock)
            {
                return _testChipFilterSet.Count > 0 && _testChipFilterSet.Contains(normalizedEpc);
            }
        }

        public void ApplyResourceConfig(ResourceAllocationMode mode, bool autoCoreAllocation, bool autoMemoryAllocation, int maxMemoryCapMb)
        {
            if (_config != null)
            {
                _config.ResourceMode = mode;
                _config.AutoCoreAllocation = autoCoreAllocation;
                _config.AutoMemoryAllocation = autoMemoryAllocation;
                _config.MaxMemoryCapMb = Math.Max(128, Math.Min(4096, maxMemoryCapMb));
            }
            _resourceManager.ApplyDynamicAllocation(
                _config,
                OperatingMode,
                RawReadsPerSecond,
                _ingestRing.FillRatio,
                PendingCount,
                _ingestRing,
                Volatile.Read(ref _processorOsThreadId),
                Volatile.Read(ref _ioOsThreadId),
                Volatile.Read(ref _ingestOsThreadId));
        }

        public bool ApplyAntennaPowers(int[] powersDbm)
        {
            if (powersDbm == null || powersDbm.Length == 0) return false;
            lock (_readerLock)
            {
                if (_reader == null) return false;
                try
                {
                    var res = _reader.SetPowers(powersDbm);
                    if (res != null && res.Success)
                    {
                        _antennaPowersDbm = powersDbm.ToArray();
                        WriteLog("Updated antenna TX powers: " + string.Join(", ", powersDbm.Select((p, idx) => "ANT" + (idx + 1) + "=" + p + "dBm")), false, BridgeLogCategory.Reader);
                        return true;
                    }
                }
                catch (Exception ex)
                {
                    WriteLog("Could not update antenna powers: " + ex.Message, true, BridgeLogCategory.Warning);
                }
            }
            return false;
        }

        public void WakeSendLoopImmediate()
        {
            _queueSignal.Set();
            try
            {
                if (_wakeSendSignal.CurrentCount == 0)
                    _wakeSendSignal.Release();
            }
            catch (SemaphoreFullException)
            {
                // Already signaled.
            }
            catch (ObjectDisposedException)
            {
                // Disposing.
            }
        }

        public void InjectSimulatedRead(string rawEpc, int antenna, int rssi = -52, int phase = 0, int frequency = 915000)
        {
            if (!_isRunning) return;
            EnqueueRawTagFast(rawEpc, antenna, rssi, phase, frequency);
        }

        public ResourceTelemetrySnapshot GetResourceTelemetry()
        {
            return new ResourceTelemetrySnapshot
            {
                Mode = _config != null ? _config.ResourceMode : ResourceAllocationMode.Auto,
                ActiveTier = _resourceManager.ActiveTier,
                LogicalCores = Math.Max(1, Environment.ProcessorCount),
                AssignedCoreMask = _resourceManager.AssignedCoreMask,
                PinnedThreadsCount = _resourceManager.PinnedThreadsCount,
                IngestRingCapacity = _ingestRing.Capacity,
                IngestRingOccupancy = _ingestRing.Occupancy,
                IngestRingDrops = _ingestRing.DroppedCount,
                RawReadsPerSecond = RawReadsPerSecond,
                ManagedMemoryMb = AdaptiveResourceManager.GetManagedMemoryMb(),
                SystemFreeMemoryMb = AdaptiveResourceManager.GetSystemFreeMemoryMb(),
                MaxMemoryCapMb = _config != null ? _config.MaxMemoryCapMb : 512,
                GcLatencyMode = _resourceManager.AppliedGcLatencyMode,
                ReaderTempCelsius = _readerTempCelsius,
                StatusSummary = _resourceManager.LastSummary
            };
        }

        public CrossingDecisionRecord[] GetRecentCrossingDecisions()
        {
            lock (_recentCrossingsLock)
            {
                var count = _recentCrossingsCount;
                var result = new CrossingDecisionRecord[count];
                for (var i = 0; i < count; i++)
                {
                    var idx = (_recentCrossingsHead - 1 - i + _recentCrossings.Length) % _recentCrossings.Length;
                    result[i] = _recentCrossings[idx];
                }
                return result;
            }
        }

        public void ForceUsbMirrorNow()
        {
            TryMirrorDailyArchiveToUsb(true);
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
                double tempC;
                ReadReaderCapabilities(reader, out version, out antCount, out powers, out tempC);
                _readerVersion = version;
                _detectedAntennaPorts = antCount;
                _antennaPowersDbm = powers;
                _readerTempCelsius = tempC;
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

                if (_config.AntennaPowersDbm != null && _config.AntennaPowersDbm.Length > 0 && _config.AntennaPowersDbm.All(p => p >= 15 && p <= 33))
                {
                    try
                    {
                        var setPow = reader.SetPowers(_config.AntennaPowersDbm);
                        if (setPow != null && setPow.Success)
                            _antennaPowersDbm = _config.AntennaPowersDbm.ToArray();
                    }
                    catch { }
                }

                var antennaResult = reader.SetInventoryAnts(_config.Antennas);
                if (!antennaResult.Success)
                {
                    TryDisconnect(reader);
                    throw new InvalidOperationException("Could not select antennas: " + antennaResult.Message);
                }

                // Honor Standby mode immediately so boxes of unissued bibs on the table never flood the spool.
                var desiredMode = OperatingMode == BridgeOperatingMode.Standby
                    ? work_mode.command_mode
                    : work_mode.auto_mode;
                var modeResult = reader.SetWorkMode(desiredMode);
                if (!modeResult.Success)
                {
                    TryDisconnect(reader);
                    throw new InvalidOperationException("Could not configure reader work mode: " + modeResult.Message);
                }

                _activeAutoOutputDelegate = item =>
                {
                    // Ultra-thin hot callback: zero locks, zero JSON, zero disk I/O, returns in <500ns.
                    EnqueueRawTagFast(item.Epc, item.Ant, item.Rssi, item.Phase, item.Frequency);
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
            _ingestSignal.ForceNotify();
            _testEventSignal.ForceNotify();
            _spoolSignal.Set();
            _queueSignal.Set();
            WakeSendLoopImmediate();

            lock (_readerLock)
            {
                DisconnectReaderLocked();
            }
            if (_processorThread != null)
            {
                try { _processorThread.Join(2500); } catch { }
                _processorThread = null;
            }
            if (_spoolWriterThread != null)
            {
                try { _spoolWriterThread.Join(3000); } catch { }
                _spoolWriterThread = null;
            }
            if (_senderThread != null)
            {
                try { _senderThread.Join(3000); } catch { }
                _senderThread = null;
            }
            if (_testForwarderThread != null)
            {
                try { _testForwarderThread.Join(1500); } catch { }
                _testForwarderThread = null;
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
            TryMirrorDailyArchiveToUsb(true);
            CompactRemainingSpoolOnStop();
            _resourceManager.ApplyDynamicAllocation(
                _config,
                BridgeOperatingMode.Standby,
                0,
                0.0,
                0,
                _ingestRing,
                0, 0, 0);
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

        /// <summary>
        /// Ultra-thin producer path called on the Vup.dll TCP thread.
        /// Captures monotonic ticks and enqueues into the cache-padded SPSC ring without locks or disk I/O.
        /// </summary>
        private void EnqueueRawTagFast(string rawEpc, int antenna, int rssi, int phase, int frequency)
        {
            if (!_isRunning || string.IsNullOrEmpty(rawEpc)) return;
            if (Volatile.Read(ref _ingestOsThreadId) == 0)
            {
                try
                {
                    Thread.CurrentThread.Priority = ThreadPriority.Highest;
                    Volatile.Write(ref _ingestOsThreadId, AdaptiveResourceManager.GetCurrentOsThreadId());
                }
                catch { }
            }

            var ticks = Stopwatch.GetTimestamp();
            Interlocked.Exchange(ref _lastTagReadTicks, ticks);
            Interlocked.Increment(ref _rawReadsCurrentSecond);

            // Drop immediately in Standby without waking downstream workers.
            if (Volatile.Read(ref _operatingMode) == (int)BridgeOperatingMode.Standby)
                return;

            var sample = new RawTagSample
            {
                Epc = rawEpc,
                Antenna = (byte)Math.Max(0, Math.Min(255, antenna)),
                Rssi = (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, rssi)),
                Phase = (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, phase)),
                Frequency = frequency,
                MonotonicTicks = ticks
            };

            _ingestRing.TryEnqueue(ref sample);
            _ingestSignal.NotifyIfParked();
        }

        private void ProcessorLoop(CancellationToken stopToken)
        {
            Volatile.Write(ref _processorOsThreadId, AdaptiveResourceManager.GetCurrentOsThreadId());
            var drainBuffer = new RawTagSample[256];
            var readyCrossings = new List<CrossingResolution>(64);
            var lastRateTick = Stopwatch.GetTimestamp();

            while (!stopToken.IsCancellationRequested)
            {
                try
                {
                    var drained = _ingestRing.DrainBatch(drainBuffer, drainBuffer.Length);
                    if (drained > 0)
                    {
                        var mode = OperatingMode;
                        var useWindow = CrossingWindowEnabled;
                        for (var i = 0; i < drained; i++)
                        {
                            try
                            {
                                ProcessSingleRawSample(ref drainBuffer[i], mode, useWindow);
                            }
                            catch (Exception ex)
                            {
                                WriteLog("Crossing processor sample warning: " + ex.Message, true, BridgeLogCategory.Warning);
                            }
                        }
                    }

                    var nowTick = Stopwatch.GetTimestamp();
                    if (CrossingWindowEnabled && _crossingAggregator.ActiveBucketCount > 0)
                    {
                        readyCrossings.Clear();
                        _crossingAggregator.FlushReady(nowTick, readyCrossings);
                        for (var i = 0; i < readyCrossings.Count; i++)
                        {
                            try
                            {
                                EmitCondensedCrossing(readyCrossings[i]);
                            }
                            catch (Exception ex)
                            {
                                WriteLog("Crossing emit warning: " + ex.Message, true, BridgeLogCategory.Warning);
                            }
                        }
                    }

                    var elapsedRateSec = (nowTick - lastRateTick) / (double)Stopwatch.Frequency;
                    if (elapsedRateSec >= 1.0)
                    {
                        var count = Interlocked.Exchange(ref _rawReadsCurrentSecond, 0);
                        var rps = (int)Math.Round(count / elapsedRateSec);
                        Volatile.Write(ref _rawReadsPerSecond, rps);
                        lastRateTick = nowTick;

                        _resourceManager.ApplyDynamicAllocation(
                            _config,
                            OperatingMode,
                            rps,
                            _ingestRing.FillRatio,
                            PendingCount,
                            _ingestRing,
                            Volatile.Read(ref _processorOsThreadId),
                            Volatile.Read(ref _ioOsThreadId),
                            Volatile.Read(ref _ingestOsThreadId));
                    }

                    if (drained == 0)
                    {
                        var waitMs = (CrossingWindowEnabled && _crossingAggregator.ActiveBucketCount > 0) ? 20 : 50;
                        _ingestSignal.Wait(waitMs, stopToken);
                    }
                }
                catch (OperationCanceledException) when (stopToken.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception ex)
                {
                    WriteLog("Crossing processor loop recovered: " + ex.Message, true, BridgeLogCategory.Warning);
                }
            }

            // Flush any buffered crossings cleanly on shutdown when in ArmedCapture.
            if (OperatingMode == BridgeOperatingMode.ArmedCapture && _crossingAggregator.ActiveBucketCount > 0)
            {
                readyCrossings.Clear();
                _crossingAggregator.FlushAll(readyCrossings);
                for (var i = 0; i < readyCrossings.Count; i++)
                {
                    EmitCondensedCrossing(readyCrossings[i]);
                }
            }
        }

        private void ProcessSingleRawSample(ref RawTagSample sample, BridgeOperatingMode mode, bool useCrossingWindow)
        {
            if (mode == BridgeOperatingMode.Standby) return;
            if (string.IsNullOrWhiteSpace(sample.Epc)) return;
            var epc = sample.Epc.Trim().ToUpperInvariant();
            if (!IsValidHexEpc(epc)) return;
            sample.Epc = epc;

            var isTestChip = IsFilteredTestChip(epc);
            if (mode == BridgeOperatingMode.AlignmentTest || isTestChip)
            {
                var testArgs = new TestChipReadEventArgs
                {
                    Epc = epc,
                    Antenna = sample.Antenna,
                    Zone = ChuteZoneMapper.Classify(sample.Antenna),
                    Rssi = sample.Rssi == 0 ? -65 : (sample.Rssi > 0 && sample.Rssi <= 120 ? -sample.Rssi : sample.Rssi),
                    Phase = sample.Phase,
                    Frequency = sample.Frequency,
                    MonotonicTicks = sample.MonotonicTicks,
                    IsLockedTestChip = isTestChip && !string.IsNullOrEmpty(_lockedTestChipEpc) && string.Equals(epc, _lockedTestChipEpc, StringComparison.Ordinal)
                };
                Interlocked.Increment(ref _testChipReadCount);
                Volatile.Write(ref _lastTestChipRead, testArgs);
                RaiseTestChipRead(testArgs);
                if (mode == BridgeOperatingMode.AlignmentTest)
                {
                    if (_testEventQueue.Count < 128)
                    {
                        _testEventQueue.Enqueue(testArgs);
                        _testEventSignal.NotifyIfParked();
                    }
                }
                // Hard guarantee: test chips and AlignmentTest reads NEVER enter spool.ndjson or official chipReads.
                return;
            }

            if (useCrossingWindow)
            {
                _crossingAggregator.AddSample(ref sample);
            }
            else
            {
                EmitImmediateRead(ref sample);
            }
        }

        private void EmitImmediateRead(ref RawTagSample sample)
        {
            var rssi = sample.Rssi == 0 ? -65 : (sample.Rssi > 0 && sample.Rssi <= 120 ? -sample.Rssi : sample.Rssi);
            var resolution = new CrossingResolution
            {
                Epc = sample.Epc,
                FirstSeenTicks = sample.MonotonicTicks,
                ChosenTicks = sample.MonotonicTicks,
                FirstSeenDeltaMs = 0,
                WindowDurationMs = 0,
                HitCount = 1,
                PeakRssi = rssi,
                EntryAntenna = sample.Antenna,
                PeakAntenna = sample.Antenna,
                ExitAntenna = sample.Antenna,
                CrossingMethod = "first-seen",
                Hits = new[] { new CrossingHitDetail { Antenna = sample.Antenna, Rssi = rssi, Phase = sample.Phase, OffsetMs = 0 } }
            };
            EmitCondensedCrossing(resolution);
        }

        private void EmitCondensedCrossing(CrossingResolution resolution)
        {
            var config = _config;
            var dedupeMs = config != null ? config.DedupeMilliseconds : 4000;
            var dedupeAcross = config == null || config.DedupeAcrossAntennas;
            var key = dedupeAcross ? resolution.Epc : (resolution.Epc + "|" + resolution.PeakAntenna);
            var monotonic = resolution.ChosenTicks;

            lock (_dedupeLock)
            {
                long last;
                if (_lastSeen.TryGetValue(key, out last) && (monotonic - last) * 1000.0 / Stopwatch.Frequency < dedupeMs)
                    return;
                _lastSeen[key] = monotonic;
            }

            var chosenUtc = MonotonicTicksToUtc(monotonic);
            var firstSeenUtc = MonotonicTicksToUtc(resolution.FirstSeenTicks);

            // Diagnostic clock-drift check without ever stepping race crossing timestamps backward.
            var wallFileTime = GetPreciseUtcFileTime();
            var chosenFileTime = chosenUtc.ToFileTimeUtc();
            var driftMs = Math.Abs((wallFileTime - chosenFileTime) / 10000.0);
            if (driftMs > 250.0 && (monotonic - Interlocked.Read(ref _lastDriftWarnTick)) / (double)Stopwatch.Frequency >= 60.0)
            {
                Interlocked.Exchange(ref _lastDriftWarnTick, monotonic);
                WriteLog("Windows system clock drifted by " + Math.Round(driftMs) + " ms; monotonic bridge clock retained.", false, BridgeLogCategory.Warning);
            }

            var sequence = Interlocked.Increment(ref _readSequence);
            var read = new BridgeEvent
            {
                Id = Guid.NewGuid().ToString("N"),
                Epc = resolution.Epc,
                Antenna = resolution.PeakAntenna,
                Timestamp = chosenUtc.ToString("O", CultureInfo.InvariantCulture),
                ReaderSequence = sequence,
                MonotonicTicks = monotonic.ToString(CultureInfo.InvariantCulture),
                MonotonicFrequency = Stopwatch.Frequency.ToString(CultureInfo.InvariantCulture),
                ClockSource = "bridge-monotonic-precise",
                PeakRssi = resolution.PeakRssi,
                HitCount = resolution.HitCount,
                EntryAntenna = resolution.EntryAntenna,
                PeakAntenna = resolution.PeakAntenna,
                ExitAntenna = resolution.ExitAntenna,
                CrossingMethod = resolution.CrossingMethod,
                FirstSeenDeltaMs = resolution.FirstSeenDeltaMs,
                ReaderId = config != null ? config.ReaderId : "reader-1"
            };

            var decision = new CrossingDecisionRecord
            {
                Epc = resolution.Epc,
                FirstSeenUtc = firstSeenUtc.ToString("O", CultureInfo.InvariantCulture),
                ChosenUtc = read.Timestamp,
                FirstSeenDeltaMs = resolution.FirstSeenDeltaMs,
                WindowDurationMs = resolution.WindowDurationMs,
                HitCount = resolution.HitCount,
                PeakRssi = resolution.PeakRssi,
                EntryAntenna = resolution.EntryAntenna,
                PeakAntenna = resolution.PeakAntenna,
                ExitAntenna = resolution.ExitAntenna,
                CrossingMethod = resolution.CrossingMethod,
                Hits = resolution.Hits
            };
            RecordCrossingDecision(decision);

            BridgeEvent dropped = null;
            long generation;
            lock (_queueLock)
            {
                generation = _queueGeneration;
                if (_pendingEvents.Count >= MaxSpoolQueuedEvents)
                {
                    dropped = _pendingEvents.Dequeue();
                }
                _pendingEvents.Enqueue(read);
                Volatile.Write(ref _pendingCount, _pendingEvents.Count);
                _spoolWriteQueue.Enqueue(new SpoolWriteItem { Event = read, Generation = generation });
                Interlocked.Increment(ref _spoolWriteQueuedCount);
            }
            if (dropped != null)
            {
                AppendDeadLetterLine(dropped, "spool_capacity_overflow", generation);
            }

            _spoolSignal.Set();
            _queueSignal.Set();
            WriteLog("EPC " + read.Epc + " (" + resolution.CrossingMethod + ", " + resolution.HitCount + " hit" + (resolution.HitCount == 1 ? "" : "s") + ")", false, BridgeLogCategory.Scan, read.Antenna);
            RaiseTagRead(read);
            RaiseCrossingResolved(decision);
        }

        private DateTime MonotonicTicksToUtc(long monotonicTicks)
        {
            var elapsed100Ns = (long)Math.Round(((double)(monotonicTicks - _anchorStopwatchTicks) * 10_000_000.0) / Stopwatch.Frequency);
            var monotonicFileTime = _anchorUtcFileTime + elapsed100Ns;
            return DateTime.FromFileTimeUtc(monotonicFileTime);
        }

        private void RecordCrossingDecision(CrossingDecisionRecord decision)
        {
            lock (_recentCrossingsLock)
            {
                _recentCrossings[_recentCrossingsHead] = decision;
                _recentCrossingsHead = (_recentCrossingsHead + 1) % _recentCrossings.Length;
                if (_recentCrossingsCount < _recentCrossings.Length)
                    _recentCrossingsCount++;
            }
        }

        private void TestForwarderLoop(CancellationToken stopToken)
        {
            while (!stopToken.IsCancellationRequested)
            {
                TestChipReadEventArgs ev;
                if (!_testEventQueue.TryDequeue(out ev))
                {
                    _testEventSignal.Wait(150, stopToken);
                    continue;
                }
                // Drop stale bursts so browser mirror always sees live signal
                while (_testEventQueue.Count > 16)
                {
                    TestChipReadEventArgs skipped;
                    if (!_testEventQueue.TryDequeue(out skipped)) break;
                    ev = skipped;
                }
                string testUrl;
                if (_config == null || !TryResolveTestEventsEndpoint(_config.RacePulseEndpoint, out testUrl))
                    continue;
                try
                {
                    var payload = BridgeJsonWriter.SerializeTestChipEvent(ev);
                    int status;
                    string body;
                    int retryAfter;
                    PostSignedPayloadWithClient(_testHttp, testUrl, payload, _config.BridgeKey, stopToken, out status, out body, out retryAfter);
                }
                catch
                {
                    // Ephemeral test events are strictly best-effort and never block or spool.
                }
            }
        }

        private static bool TryResolveTestEventsEndpoint(string endpoint, out string testEndpoint)
        {
            testEndpoint = null;
            if (string.IsNullOrWhiteSpace(endpoint)) return false;
            var trimmed = endpoint.Trim().TrimEnd('/');
            if (trimmed.EndsWith("/api/rfid-events", StringComparison.OrdinalIgnoreCase))
            {
                testEndpoint = trimmed.Substring(0, trimmed.Length - "/api/rfid-events".Length) + "/api/rfid-test-events";
                return true;
            }
            return false;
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
            Volatile.Write(ref _ioOsThreadId, AdaptiveResourceManager.GetCurrentOsThreadId());
            try { Thread.CurrentThread.Priority = ThreadPriority.AboveNormal; } catch { }
            while (!stopToken.IsCancellationRequested || Volatile.Read(ref _spoolWriteQueuedCount) > 0 || !_spoolWriteQueue.IsEmpty)
            {
                if (!stopToken.IsCancellationRequested && _spoolWriteQueue.IsEmpty)
                {
                    _spoolSignal.WaitOne(SpoolFlushIntervalMs);
                }

                if (_spoolWriteQueue.IsEmpty)
                {
                    TryMirrorDailyArchiveToUsb(false);
                    if (stopToken.IsCancellationRequested) break;
                    continue;
                }

                // Coalesce a brief burst before flushing once to disk so ingest never blocks.
                if (!stopToken.IsCancellationRequested && Volatile.Read(ref _spoolWriteQueuedCount) < SpoolFlushBatchSize)
                {
                    stopToken.WaitHandle.WaitOne(SpoolFlushIntervalMs);
                }

                var batch = new List<SpoolWriteItem>(SpoolFlushBatchSize);
                SpoolWriteItem item;
                while (batch.Count < SpoolFlushBatchSize && _spoolWriteQueue.TryDequeue(out item))
                {
                    batch.Add(item);
                }

                if (batch.Count > 0)
                {
                    Interlocked.Add(ref _spoolWriteQueuedCount, -batch.Count);
                    AppendSpoolBatchDurable(batch);
                }
                TryMirrorDailyArchiveToUsb(false);
            }
        }

        private void TryMirrorDailyArchiveToUsb(bool force)
        {
            var usbDir = _config != null ? (_config.UsbMirrorDirectory ?? "").Trim() : "";
            if (string.IsNullOrEmpty(usbDir)) return;
            if (!force && Volatile.Read(ref _usbMirrorDirty) == 0) return;

            var nowTick = Stopwatch.GetTimestamp();
            if (!force && (nowTick - _lastUsbMirrorTick) / (double)Stopwatch.Frequency < 5.0)
                return;

            var spoolDir = string.IsNullOrEmpty(_spoolPath) ? "" : Path.GetDirectoryName(_spoolPath);
            if (string.IsNullOrEmpty(spoolDir)) return;
            var fileName = "scans-" + DateTime.UtcNow.ToString("yyyyMMdd", CultureInfo.InvariantCulture) + ".ndjson";
            var archiveFile = Path.Combine(spoolDir, "archive", fileName);
            if (!File.Exists(archiveFile)) return;

            try
            {
                var root = Path.GetPathRoot(usbDir);
                if (!string.IsNullOrEmpty(root) && !Directory.Exists(root))
                {
                    _lastUsbMirrorStatus = "USB drive unplugged (" + root + ")";
                    return;
                }
                Directory.CreateDirectory(usbDir);
                var dest = Path.Combine(usbDir, fileName);
                var tmpDest = dest + ".tmp";
                lock (_spoolFileLock)
                {
                    File.Copy(archiveFile, tmpDest, true);
                }
                ReplaceFileWithRetry(tmpDest, dest);
                try { File.Delete(tmpDest); } catch { }
                Volatile.Write(ref _usbMirrorDirty, 0);
                _lastUsbMirrorTick = nowTick;
                _lastUsbMirrorUtc = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
                _lastUsbMirrorStatus = "Synced (" + dest + ")";
            }
            catch (Exception ex)
            {
                _lastUsbMirrorStatus = "USB mirror paused: " + ex.Message;
            }
        }

        private bool WaitSendBackoff(int delayMs, CancellationToken stopToken)
        {
            if (delayMs <= 0) return stopToken.IsCancellationRequested;
            try
            {
                var handles = new[] { stopToken.WaitHandle, _wakeSendSignal.AvailableWaitHandle };
                var idx = WaitHandle.WaitAny(handles, delayMs);
                if (idx == 1)
                {
                    // Drain semaphore count so subsequent waits pause normally unless re-signaled.
                    _wakeSendSignal.Wait(0);
                }
            }
            catch (ObjectDisposedException)
            {
                return true;
            }
            return stopToken.IsCancellationRequested;
        }

        private void SendLoop(CancellationToken stopToken)
        {
            try { Thread.CurrentThread.Priority = ThreadPriority.AboveNormal; } catch { }
            var consecutiveFailures = 0;
            var lastPruneTick = Stopwatch.GetTimestamp();
            long lastWaitLogTick = 0;
            var wasWaitingForRace = false;
            while (!stopToken.IsCancellationRequested)
            {
                List<BridgeEvent> batch;
                long batchGeneration = 0;
                lock (_queueLock)
                {
                    batchGeneration = _queueGeneration;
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
                    var payload = useBatch
                        ? BridgeJsonWriter.SerializeWireBatch(batch)
                        : BridgeJsonWriter.SerializeWireSingle(batch[0]);

                    int statusCode;
                    string responseBody;
                    int retryAfterSeconds;
                    PostSignedPayload(targetUrl, payload, _config.BridgeKey, stopToken, out statusCode, out responseBody, out retryAfterSeconds);

                    if (Volatile.Read(ref _queueGeneration) != batchGeneration)
                    {
                        consecutiveFailures = 0;
                        wasWaitingForRace = false;
                        continue;
                    }

                    if (statusCode >= 200 && statusCode < 300)
                    {
                        consecutiveFailures = 0;
                        wasWaitingForRace = false;
                        lastWaitLogTick = 0;
                        var delivered = useBatch ? batch : new List<BridgeEvent> { batch[0] };
                        MarkDeliveredAndCompactIfNeeded(delivered, batchGeneration);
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
                        WaitSendBackoff(3000, stopToken);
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
                            if (Volatile.Read(ref _queueGeneration) != batchGeneration)
                                break;

                            int singleStatus;
                            string singleBody;
                            int singleRetryAfter;
                            PostSignedPayload(_config.RacePulseEndpoint, BridgeJsonWriter.SerializeWireSingle(item), _config.BridgeKey, stopToken, out singleStatus, out singleBody, out singleRetryAfter);
                            if (Volatile.Read(ref _queueGeneration) != batchGeneration)
                                break;

                            if (singleStatus >= 200 && singleStatus < 300)
                            {
                                MarkDeliveredAndCompactIfNeeded(new List<BridgeEvent> { item }, batchGeneration);
                            }
                            else if (singleStatus == 400 || singleStatus == 422)
                            {
                                singleFailed += 1;
                                MarkDeliveredAndCompactIfNeeded(new List<BridgeEvent> { item }, batchGeneration);
                                AppendDeadLetterLine(item, "HTTP_" + singleStatus + (string.IsNullOrWhiteSpace(singleBody) ? "" : ": " + singleBody.Trim()), batchGeneration);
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
                        MarkDeliveredAndCompactIfNeeded(new List<BridgeEvent> { batch[0] }, batchGeneration);
                        AppendDeadLetterLine(batch[0], "HTTP_" + statusCode + (string.IsNullOrWhiteSpace(responseBody) ? "" : ": " + responseBody.Trim()), batchGeneration);
                        WriteLog("Moved malformed scan to dead-letter (HTTP " + statusCode + ").", true, BridgeLogCategory.Error);
                        continue;
                    }

                    throw new InvalidOperationException("RacePulse returned HTTP " + statusCode + (string.IsNullOrWhiteSpace(serverMessage) ? "" : ": " + serverMessage));
                }
                catch (OperationCanceledException) when (stopToken.IsCancellationRequested)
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
                    WaitSendBackoff(baseDelayMs + jitterMs, stopToken);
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

        private void PostSignedPayload(string url, string payload, string bridgeKey, CancellationToken stopToken, out int statusCode, out string responseBody, out int retryAfterSeconds)
        {
            var client = BridgeConfig.IsLocalOrPrivateUri(url) ? _localHttp : _http;
            PostSignedPayloadWithClient(client, url, payload, bridgeKey, stopToken, out statusCode, out responseBody, out retryAfterSeconds);
        }

        private static void PostSignedPayloadWithClient(HttpClient client, string url, string payload, string bridgeKey, CancellationToken stopToken, out int statusCode, out string responseBody, out int retryAfterSeconds)
        {
            retryAfterSeconds = 0;
            var ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
            var nonce = Guid.NewGuid().ToString("N");
            var sigInput = ts + "." + nonce + "." + payload;
            string signature;
            using (var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(bridgeKey ?? string.Empty)))
            {
                var hashBytes = hmac.ComputeHash(Encoding.UTF8.GetBytes(sigInput));
                signature = BitConverter.ToString(hashBytes).Replace("-", string.Empty).ToLowerInvariant();
            }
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

        public BridgeQueueCounts GetQueueCounts(string spoolDirectory = null)
        {
            if (_isRunning)
            {
                return new BridgeQueueCounts
                {
                    PendingCount = PendingCount,
                    DeadLetterCount = DeadLetterCount
                };
            }

            string spoolPath;
            string ackPath;
            string deadLetterPath;
            ResolveSpoolFilePaths(spoolDirectory, out spoolPath, out ackPath, out deadLetterPath);

            int pending;
            int deadLetter;
            lock (_queueLock)
            {
                lock (_spoolFileLock)
                {
                    if (_pendingEvents.Count > 0 && string.Equals(spoolPath, _spoolPath, StringComparison.OrdinalIgnoreCase))
                        pending = _pendingEvents.Count;
                    else
                        pending = CountPendingOnDiskLocked(spoolPath, ackPath);

                    deadLetter = CountNonEmptyLines(deadLetterPath);

                    if (string.IsNullOrEmpty(_spoolPath) || string.Equals(spoolPath, _spoolPath, StringComparison.OrdinalIgnoreCase))
                    {
                        _spoolPath = spoolPath;
                        _ackPath = ackPath;
                        _deadLetterPath = deadLetterPath;
                        Volatile.Write(ref _pendingCount, pending);
                        Volatile.Write(ref _deadLetterCount, deadLetter);
                    }
                }
            }

            return new BridgeQueueCounts
            {
                PendingCount = pending,
                DeadLetterCount = deadLetter
            };
        }

        public BridgeQueueResetResult ResetQueues(string spoolDirectory = null, bool includeDeadLetter = true)
        {
            string spoolPath;
            string ackPath;
            string deadLetterPath;
            ResolveSpoolFilePaths(spoolDirectory, out spoolPath, out ackPath, out deadLetterPath);

            var clearedPending = 0;
            var clearedDeadLetter = 0;

            lock (_queueLock)
            {
                lock (_spoolFileLock)
                {
                    Interlocked.Increment(ref _queueGeneration);

                    clearedPending = _pendingEvents.Count;
                    _pendingEvents.Clear();
                    Volatile.Write(ref _pendingCount, 0);
                    _ackedSinceCompaction = 0;
                    _lastCompactionTick = Stopwatch.GetTimestamp();

                    SpoolWriteItem discarded;
                    while (_spoolWriteQueue.TryDequeue(out discarded)) { }
                    Volatile.Write(ref _spoolWriteQueuedCount, 0);

                    if (clearedPending == 0 && File.Exists(spoolPath))
                        clearedPending = CountPendingOnDiskLocked(spoolPath, ackPath);

                    TruncateFileWithRetry(spoolPath);
                    TruncateFileWithRetry(ackPath);
                    var tmpPath = spoolPath + ".tmp";
                    if (File.Exists(tmpPath))
                    {
                        try { File.Delete(tmpPath); } catch { }
                    }

                    if (includeDeadLetter)
                    {
                        clearedDeadLetter = File.Exists(deadLetterPath)
                            ? CountNonEmptyLines(deadLetterPath)
                            : Volatile.Read(ref _deadLetterCount);
                        TruncateFileWithRetry(deadLetterPath);
                        Volatile.Write(ref _deadLetterCount, 0);
                    }
                }
            }

            var result = new BridgeQueueResetResult
            {
                ClearedPendingCount = clearedPending,
                ClearedDeadLetterCount = clearedDeadLetter
            };

            if (includeDeadLetter)
            {
                WriteLog("Queue reset: cleared " + result.ClearedPendingCount + " queued and " + result.ClearedDeadLetterCount + " failed scan(s).", false, BridgeLogCategory.System);
            }
            else
            {
                WriteLog("Cleared " + result.ClearedPendingCount + " queued scan(s) from local spool.", false, BridgeLogCategory.System);
            }

            NotifyHealth("Queue reset.", true);
            return result;
        }

        public int ClearPendingSpool(string spoolDirectory = null)
        {
            return ResetQueues(spoolDirectory, false).ClearedPendingCount;
        }

        public string GetSpoolDirectoryPath(string spoolDirectory = null)
        {
            return ResolveSpoolDirectory(spoolDirectory);
        }

        /// <summary>
        /// Exports a clean, read-only NDJSON copy of the local spool (and optionally
        /// unwrapped dead-letter records) without modifying or deleting any spool file.
        /// </summary>
        public int ExportSpoolBackupCopy(string spoolDirectory, string destinationPath, bool includeDeadLetter = false)
        {
            if (string.IsNullOrWhiteSpace(destinationPath))
                throw new ArgumentException("Destination file path is required.", nameof(destinationPath));

            var events = ReadPreservedSpoolSnapshot(spoolDirectory, includeDeadLetter);
            var json = GetThreadJson();
            var parent = Path.GetDirectoryName(destinationPath);
            if (!string.IsNullOrEmpty(parent))
                Directory.CreateDirectory(parent);

            var tmpPath = destinationPath + ".tmp";
            using (var writer = new StreamWriter(tmpPath, false, new UTF8Encoding(false)))
            {
                foreach (var ev in events)
                {
                    writer.WriteLine(json.Serialize(ev));
                }
                writer.Flush();
            }
            ReplaceFileWithRetry(tmpPath, destinationPath);
            try { File.Delete(tmpPath); } catch { }
            WriteLog("Exported " + events.Count + " spooled scan(s) to " + destinationPath + " (source spool untouched).", false, BridgeLogCategory.System);
            return events.Count;
        }

        /// <summary>
        /// Delivers spooled scans to the RacePulse server WITHOUT connecting to a physical
        /// VF-787P reader and WITHOUT modifying, compacting, or deleting spool.ndjson,
        /// spool.ack, or dead-letter.ndjson. Tracks non-destructive progress in a separate
        /// spool-preserved-sent.ack sidecar so interrupted flushes resume cleanly.
        /// </summary>
        public BridgeSpoolFlushResult FlushSpoolPreservingQueue(
            BridgeConfig config,
            bool includeDeadLetter = true,
            bool includeAlreadySent = false,
            CancellationToken stopToken = default(CancellationToken),
            Action<BridgeSpoolFlushProgress> onProgress = null)
        {
            BridgeConfig.ValidateForDelivery(config);
            var spoolDir = ResolveSpoolDirectory(config.SpoolDirectory);
            var sentCursorPath = Path.Combine(spoolDir, "spool-preserved-sent.ack");

            var allEvents = ReadPreservedSpoolSnapshot(config.SpoolDirectory, includeDeadLetter);
            var alreadySent = includeAlreadySent
                ? new HashSet<string>(StringComparer.Ordinal)
                : ReadAckSetReadOnly(sentCursorPath);

            var toSend = new List<BridgeEvent>(allEvents.Count);
            var skippedAlreadySent = 0;
            foreach (var ev in allEvents)
            {
                if (!includeAlreadySent && !string.IsNullOrEmpty(ev.Id) && alreadySent.Contains(ev.Id))
                {
                    skippedAlreadySent += 1;
                    continue;
                }
                toSend.Add(ev);
            }

            var result = new BridgeSpoolFlushResult
            {
                TotalCandidateCount = allEvents.Count,
                SkippedAlreadySentCount = skippedAlreadySent,
                SpoolPreserved = true
            };

            if (toSend.Count == 0)
            {
                onProgress?.Invoke(new BridgeSpoolFlushProgress
                {
                    TotalCandidateCount = result.TotalCandidateCount,
                    DeliveredCount = 0,
                    SkippedAlreadySentCount = result.SkippedAlreadySentCount,
                    FailedCount = 0,
                    StatusMessage = allEvents.Count == 0
                        ? "No scans found in spool."
                        : "All " + skippedAlreadySent + " spooled scan(s) were already sent (spool preserved)."
                });
                return result;
            }

            var json = GetThreadJson();
            var batchEndpointUnsupported = false;
            string batchUrl;
            var hasBatchUrl = TryResolveBatchEndpoint(config.RacePulseEndpoint, out batchUrl);
            var offset = 0;
            var transientFailures = 0;

            while (offset < toSend.Count)
            {
                if (stopToken.IsCancellationRequested)
                {
                    result.Cancelled = true;
                    result.StoppedReason = "Cancelled by operator.";
                    break;
                }

                var take = batchEndpointUnsupported ? 1 : Math.Min(DeliveryBatchSize, toSend.Count - offset);
                var batch = toSend.GetRange(offset, take);
                var useBatch = !batchEndpointUnsupported && batch.Count > 1 && hasBatchUrl;
                var targetUrl = useBatch ? batchUrl : config.RacePulseEndpoint;
                var payload = useBatch
                    ? json.Serialize(new { events = batch.Select(ToWireEvent).ToArray() })
                    : json.Serialize(ToWireEvent(batch[0]));

                try
                {
                    int statusCode;
                    string responseBody;
                    int retryAfterSeconds;
                    PostSignedPayload(targetUrl, payload, config.BridgeKey, stopToken, out statusCode, out responseBody, out retryAfterSeconds);

                    if (statusCode >= 200 && statusCode < 300)
                    {
                        transientFailures = 0;
                        var delivered = useBatch ? batch : new List<BridgeEvent> { batch[0] };
                        AppendPreservedSentIds(sentCursorPath, delivered);
                        offset += delivered.Count;
                        result.DeliveredCount += delivered.Count;
                        WriteLog("Sent " + delivered.Count + " queued scan(s) to RacePulse (spool preserved).", false, BridgeLogCategory.Delivery);
                        onProgress?.Invoke(new BridgeSpoolFlushProgress
                        {
                            TotalCandidateCount = result.TotalCandidateCount,
                            DeliveredCount = result.DeliveredCount,
                            SkippedAlreadySentCount = result.SkippedAlreadySentCount,
                            FailedCount = result.FailedCount,
                            StatusMessage = "Sent " + result.DeliveredCount + " / " + toSend.Count + " scan(s) (spool preserved)…"
                        });
                        continue;
                    }

                    if (useBatch && statusCode == 404)
                    {
                        batchEndpointUnsupported = true;
                        continue;
                    }

                    string serverCode;
                    string serverMessage;
                    TryParseServerError(responseBody, out serverCode, out serverMessage);

                    if (statusCode == 409 || (statusCode == 401 && string.Equals(serverCode, "bridge_race_unset", StringComparison.OrdinalIgnoreCase)))
                    {
                        result.StoppedReason = "No active race is bound on the server. Open the race in Timing Console or enter Active Race ID, then run Send queue again.";
                        WriteLog(result.StoppedReason, false, BridgeLogCategory.Warning);
                        break;
                    }

                    if (statusCode == 401 || statusCode == 403 || statusCode == 404)
                    {
                        result.StoppedReason = statusCode == 404
                            ? "Endpoint not found (HTTP 404) at " + targetUrl + "."
                            : DescribeAuthRejection(statusCode, serverCode, serverMessage);
                        WriteLog(result.StoppedReason, true, BridgeLogCategory.Error);
                        break;
                    }

                    if (statusCode == 429)
                    {
                        transientFailures += 1;
                        if (transientFailures > 6)
                        {
                            result.StoppedReason = "Rate limited repeatedly by RacePulse (HTTP 429). Retry shortly to resume.";
                            WriteLog(result.StoppedReason, true, BridgeLogCategory.Warning);
                            break;
                        }
                        var waitSec = Math.Max(2, retryAfterSeconds > 0 ? Math.Min(30, retryAfterSeconds) : Math.Min(20, 3 * transientFailures));
                        WriteLog("Rate limited (HTTP 429); waiting " + waitSec + "s before resuming spool flush…", false, BridgeLogCategory.Warning);
                        if (stopToken.WaitHandle.WaitOne(waitSec * 1000))
                        {
                            result.Cancelled = true;
                            result.StoppedReason = "Cancelled by operator.";
                            break;
                        }
                        continue;
                    }

                    if ((statusCode == 400 || statusCode == 422) && useBatch)
                    {
                        // Isolate individual records without deleting anything from source spool.
                        foreach (var item in batch)
                        {
                            if (stopToken.IsCancellationRequested)
                            {
                                result.Cancelled = true;
                                result.StoppedReason = "Cancelled by operator.";
                                break;
                            }
                            int singleStatus;
                            string singleBody;
                            int singleRetryAfter;
                            PostSignedPayload(config.RacePulseEndpoint, json.Serialize(ToWireEvent(item)), config.BridgeKey, stopToken, out singleStatus, out singleBody, out singleRetryAfter);
                            if (singleStatus >= 200 && singleStatus < 300)
                            {
                                AppendPreservedSentIds(sentCursorPath, new List<BridgeEvent> { item });
                                result.DeliveredCount += 1;
                            }
                            else if (singleStatus == 400 || singleStatus == 422)
                            {
                                result.FailedCount += 1;
                            }
                            else
                            {
                                throw new InvalidOperationException("RacePulse returned HTTP " + singleStatus);
                            }
                            offset += 1;
                        }
                        if (result.Cancelled) break;
                        transientFailures = 0;
                        continue;
                    }

                    if (statusCode == 400 || statusCode == 422)
                    {
                        result.FailedCount += 1;
                        offset += 1;
                        transientFailures = 0;
                        continue;
                    }

                    throw new InvalidOperationException("RacePulse returned HTTP " + statusCode + (string.IsNullOrWhiteSpace(serverMessage) ? "" : ": " + serverMessage));
                }
                catch (OperationCanceledException) when (stopToken.IsCancellationRequested)
                {
                    result.Cancelled = true;
                    result.StoppedReason = "Cancelled by operator.";
                    break;
                }
                catch (Exception ex)
                {
                    transientFailures += 1;
                    var detail = ExtractRootExceptionMessage(ex);
                    if (transientFailures > 3)
                    {
                        result.StoppedReason = "Cannot reach RacePulse API at " + config.RacePulseEndpoint + ": " + detail + ". Progress saved; run Send queue again to resume.";
                        WriteLog(result.StoppedReason, true, BridgeLogCategory.Error);
                        break;
                    }
                    var delayMs = 1000 * transientFailures;
                    WriteLog("Temporary delivery error (" + detail + "); retrying in " + transientFailures + "s…", false, BridgeLogCategory.Warning);
                    if (stopToken.WaitHandle.WaitOne(delayMs))
                    {
                        result.Cancelled = true;
                        result.StoppedReason = "Cancelled by operator.";
                        break;
                    }
                }
            }

            onProgress?.Invoke(new BridgeSpoolFlushProgress
            {
                TotalCandidateCount = result.TotalCandidateCount,
                DeliveredCount = result.DeliveredCount,
                SkippedAlreadySentCount = result.SkippedAlreadySentCount,
                FailedCount = result.FailedCount,
                StatusMessage = string.IsNullOrEmpty(result.StoppedReason)
                    ? "Completed: delivered " + result.DeliveredCount + " scan(s) (spool preserved intact)."
                    : result.StoppedReason
            });
            return result;
        }

        private List<BridgeEvent> ReadPreservedSpoolSnapshot(string spoolDirectory, bool includeDeadLetter)
        {
            string spoolPath;
            string ackPath;
            string deadLetterPath;
            ResolveSpoolFilePaths(spoolDirectory, out spoolPath, out ackPath, out deadLetterPath);

            var events = new List<BridgeEvent>();
            var seenIds = new HashSet<string>(StringComparer.Ordinal);
            var json = GetThreadJson();

            lock (_spoolFileLock)
            {
                if (!string.IsNullOrEmpty(spoolPath) && File.Exists(spoolPath))
                {
                    foreach (var line in ReadLinesSharedReadOnly(spoolPath))
                    {
                        if (string.IsNullOrWhiteSpace(line)) continue;
                        try
                        {
                            var ev = json.Deserialize<BridgeEvent>(line);
                            if (ev != null && !string.IsNullOrWhiteSpace(ev.Epc))
                            {
                                if (string.IsNullOrWhiteSpace(ev.Id)) ev.Id = Guid.NewGuid().ToString("N");
                                if (seenIds.Add(ev.Id))
                                    events.Add(ev);
                            }
                        }
                        catch
                        {
                            // Skip corrupt line without altering spool.ndjson.
                        }
                    }
                }

                if (includeDeadLetter && !string.IsNullOrEmpty(deadLetterPath) && File.Exists(deadLetterPath))
                {
                    foreach (var line in ReadLinesSharedReadOnly(deadLetterPath))
                    {
                        if (string.IsNullOrWhiteSpace(line)) continue;
                        try
                        {
                            var wrapper = json.Deserialize<Dictionary<string, object>>(line);
                            if (wrapper == null || !wrapper.ContainsKey("ev")) continue;
                            var ev = json.Deserialize<BridgeEvent>(json.Serialize(wrapper["ev"]));
                            if (ev != null && !string.IsNullOrWhiteSpace(ev.Epc))
                            {
                                if (string.IsNullOrWhiteSpace(ev.Id)) ev.Id = Guid.NewGuid().ToString("N");
                                if (seenIds.Add(ev.Id))
                                    events.Add(ev);
                            }
                        }
                        catch
                        {
                            // Skip corrupt dead-letter line without altering dead-letter.ndjson.
                        }
                    }
                }
            }

            return events;
        }

        private static IEnumerable<string> ReadLinesSharedReadOnly(string path)
        {
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (var reader = new StreamReader(fs, Encoding.UTF8))
            {
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    yield return line;
                }
            }
        }

        private static HashSet<string> ReadAckSetReadOnly(string ackPath)
        {
            var set = new HashSet<string>(StringComparer.Ordinal);
            if (string.IsNullOrEmpty(ackPath) || !File.Exists(ackPath)) return set;
            try
            {
                foreach (var line in ReadLinesSharedReadOnly(ackPath))
                {
                    var trimmed = line.Trim();
                    if (!string.IsNullOrEmpty(trimmed)) set.Add(trimmed);
                }
            }
            catch
            {
                // Ignore read failure on sidecar cursor.
            }
            return set;
        }

        private void AppendPreservedSentIds(string sentCursorPath, List<BridgeEvent> delivered)
        {
            if (string.IsNullOrEmpty(sentCursorPath) || delivered == null || delivered.Count == 0) return;
            var parent = Path.GetDirectoryName(sentCursorPath);
            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
            var payload = string.Join(Environment.NewLine, delivered.Select(d => d.Id)) + Environment.NewLine;
            var bytes = Encoding.UTF8.GetBytes(payload);
            lock (_spoolFileLock)
            {
                using (var fs = new FileStream(sentCursorPath, FileMode.Append, FileAccess.Write, FileShare.Read))
                {
                    fs.Write(bytes, 0, bytes.Length);
                    fs.Flush(true);
                }
            }
        }

        public int ReplayDeadLetter(string spoolDirectory = null)
        {
            string spoolPath;
            string ackPath;
            string deadLetterPath;
            ResolveSpoolFilePaths(spoolDirectory, out spoolPath, out ackPath, out deadLetterPath);
            if (string.IsNullOrEmpty(deadLetterPath) || !File.Exists(deadLetterPath)) return 0;

            var replayed = new List<BridgeEvent>();
            var json = GetThreadJson();

            lock (_queueLock)
            {
                lock (_spoolFileLock)
                {
                    try
                    {
                        var lines = File.ReadAllLines(deadLetterPath, Encoding.UTF8);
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
                            var parentDir = Path.GetDirectoryName(spoolPath);
                            if (!string.IsNullOrEmpty(parentDir))
                                Directory.CreateDirectory(parentDir);

                            var sb = new StringBuilder(replayed.Count * 240);
                            foreach (var ev in replayed)
                            {
                                _pendingEvents.Enqueue(ev);
                                sb.AppendLine(json.Serialize(ev));
                            }
                            var bytes = Encoding.UTF8.GetBytes(sb.ToString());
                            using (var fs = new FileStream(spoolPath, FileMode.Append, FileAccess.Write, FileShare.Read))
                            {
                                fs.Write(bytes, 0, bytes.Length);
                                fs.Flush(true);
                            }

                            _spoolPath = spoolPath;
                            _ackPath = ackPath;
                            _deadLetterPath = deadLetterPath;
                            Volatile.Write(ref _pendingCount, _pendingEvents.Count);
                            TruncateFileWithRetry(deadLetterPath);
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
                NotifyHealth("", true);
            }
            return replayed.Count;
        }

        private void ResolveSpoolFilePaths(string spoolDirectory, out string spoolPath, out string ackPath, out string deadLetterPath)
        {
            if (_isRunning && !string.IsNullOrEmpty(_spoolPath))
            {
                spoolPath = _spoolPath;
                ackPath = _ackPath;
                deadLetterPath = _deadLetterPath;
                return;
            }
            if (!string.IsNullOrWhiteSpace(spoolDirectory))
            {
                var explicitDir = ResolveSpoolDirectory(spoolDirectory);
                spoolPath = Path.Combine(explicitDir, "spool.ndjson");
                ackPath = Path.Combine(explicitDir, "spool.ack");
                deadLetterPath = Path.Combine(explicitDir, "dead-letter.ndjson");
                return;
            }
            if (!string.IsNullOrEmpty(_spoolPath))
            {
                spoolPath = _spoolPath;
                ackPath = _ackPath;
                deadLetterPath = _deadLetterPath;
                return;
            }
            var defaultDir = ResolveSpoolDirectory(null);
            spoolPath = Path.Combine(defaultDir, "spool.ndjson");
            ackPath = Path.Combine(defaultDir, "spool.ack");
            deadLetterPath = Path.Combine(defaultDir, "dead-letter.ndjson");
        }

        private static int CountNonEmptyLines(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) return 0;
            try
            {
                return File.ReadLines(path, Encoding.UTF8).Count(l => !string.IsNullOrWhiteSpace(l));
            }
            catch
            {
                return 0;
            }
        }

        private static int CountPendingOnDiskLocked(string spoolPath, string ackPath)
        {
            var total = CountNonEmptyLines(spoolPath);
            if (total <= 0 || string.IsNullOrEmpty(ackPath) || !File.Exists(ackPath))
                return total;
            try
            {
                var acked = new HashSet<string>(StringComparer.Ordinal);
                foreach (var line in File.ReadLines(ackPath, Encoding.UTF8))
                {
                    var trimmed = line.Trim();
                    if (!string.IsNullOrEmpty(trimmed)) acked.Add(trimmed);
                }
                return Math.Max(0, total - acked.Count);
            }
            catch
            {
                return total;
            }
        }

        private static void TruncateFileWithRetry(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) return;
            for (var attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    File.WriteAllText(path, string.Empty, Encoding.UTF8);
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

        private void AppendSpoolBatchDurable(List<SpoolWriteItem> batch)
        {
            if (string.IsNullOrEmpty(_spoolPath) || batch == null || batch.Count == 0) return;
            lock (_spoolFileLock)
            {
                var activeGen = Volatile.Read(ref _queueGeneration);
                var sb = new StringBuilder(batch.Count * 280);
                foreach (var item in batch)
                {
                    if (item.Generation == activeGen && item.Event != null)
                        BridgeJsonWriter.AppendSpoolLine(sb, item.Event);
                }
                if (sb.Length == 0) return;
                var bytes = Encoding.UTF8.GetBytes(sb.ToString());
                try
                {
                    using (var fs = new FileStream(_spoolPath, FileMode.Append, FileAccess.Write, FileShare.Read, 65536))
                    {
                        fs.Write(bytes, 0, bytes.Length);
                        fs.Flush(true);
                    }
                    // Failsafe immutable raw scan archive: never deleted by spool compaction or queue reset.
                    var spoolDir = Path.GetDirectoryName(_spoolPath);
                    if (!string.IsNullOrEmpty(spoolDir))
                    {
                        var archiveDir = Path.Combine(spoolDir, "archive");
                        Directory.CreateDirectory(archiveDir);
                        var archiveFile = Path.Combine(archiveDir, "scans-" + DateTime.UtcNow.ToString("yyyyMMdd", CultureInfo.InvariantCulture) + ".ndjson");
                        using (var afs = new FileStream(archiveFile, FileMode.Append, FileAccess.Write, FileShare.Read, 65536))
                        {
                            afs.Write(bytes, 0, bytes.Length);
                            afs.Flush(true);
                        }
                        Volatile.Write(ref _usbMirrorDirty, 1);
                    }
                }
                catch (Exception ex)
                {
                    WriteLog("Could not persist scan batch to spool: " + ex.Message, true);
                }
            }
        }

        private void AppendDeadLetterLine(BridgeEvent read, string reason, long expectedGeneration = -1)
        {
            if (string.IsNullOrEmpty(_deadLetterPath)) return;
            var serialized = GetThreadJson().Serialize(new { failedAt = DateTime.UtcNow.ToString("O"), reason = reason, ev = read });
            var added = false;
            lock (_spoolFileLock)
            {
                if (expectedGeneration >= 0 && Volatile.Read(ref _queueGeneration) != expectedGeneration)
                    return;
                try
                {
                    AppendLineDurable(_deadLetterPath, serialized);
                    Interlocked.Increment(ref _deadLetterCount);
                    added = true;
                }
                catch (Exception ex)
                {
                    WriteLog("Could not persist dead-letter scan: " + ex.Message, true);
                }
            }
            if (added) NotifyHealth();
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

        private void MarkDeliveredAndCompactIfNeeded(List<BridgeEvent> delivered, long expectedGeneration = -1)
        {
            if (delivered == null || delivered.Count == 0) return;
            var deliveredIds = new HashSet<string>(delivered.Select(d => d.Id), StringComparer.Ordinal);
            var json = GetThreadJson();

            BridgeEvent[] compactSnapshot = null;
            lock (_queueLock)
            {
                if (expectedGeneration >= 0 && _queueGeneration != expectedGeneration)
                    return;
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
                if (expectedGeneration >= 0 && Volatile.Read(ref _queueGeneration) != expectedGeneration)
                    return;
                var flushToDisk = Volatile.Read(ref _pendingCount) == 0;
                try
                {
                    if (compactSnapshot != null)
                    {
                        CompactSpoolLocked(json, compactSnapshot);
                    }
                    else
                    {
                        AppendAckIdsLocked(delivered, flushToDisk);
                    }
                }
                catch (Exception ex)
                {
                    if (compactSnapshot != null)
                    {
                        try { AppendAckIdsLocked(delivered, flushToDisk); } catch { }
                    }
                    WriteLog("Could not update spool state: " + ex.Message, true);
                }
            }
        }

        private void AppendAckIdsLocked(List<BridgeEvent> delivered, bool flushToDisk = true)
        {
            if (string.IsNullOrEmpty(_ackPath) || delivered == null || delivered.Count == 0) return;
            var ackPayload = string.Join(Environment.NewLine, delivered.Select(d => d.Id)) + Environment.NewLine;
            var ackBytes = Encoding.UTF8.GetBytes(ackPayload);
            using (var fs = new FileStream(_ackPath, FileMode.Append, FileAccess.Write, FileShare.Read))
            {
                fs.Write(ackBytes, 0, ackBytes.Length);
                if (flushToDisk) fs.Flush(true);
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
            var lines = snapshot.Select(ev => BridgeJsonWriter.SerializeSpoolLine(ev));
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

        private void NotifyHealth(string detail = "", bool force = false)
        {
            var handler = HealthChanged;
            if (!string.IsNullOrEmpty(detail))
                _lastHealthDetail = detail;
            if (handler == null) return;

            var state = _healthState;
            var pending = PendingCount;
            var hasPending = pending > 0;
            var deadLetter = DeadLetterCount;
            var nowTick = Stopwatch.GetTimestamp();
            var resolvedDetail = !string.IsNullOrEmpty(detail) ? detail : _lastHealthDetail;

            if (!force &&
                state == BridgeHealthState.Connected &&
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

            handler(this, new BridgeHealthEventArgs(state, resolvedDetail, pending, deadLetter));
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

        private void RaiseTestChipRead(TestChipReadEventArgs args)
        {
            var handler = TestChipRead;
            if (handler != null) handler(this, args);
        }

        private void RaiseCrossingResolved(CrossingDecisionRecord decision)
        {
            var handler = CrossingResolved;
            if (handler != null) handler(this, decision);
        }

        private void RaiseOperatingModeChanged(BridgeOperatingMode mode)
        {
            var handler = OperatingModeChanged;
            if (handler != null) handler(this, mode);
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
            Stop();
            _http.Dispose();
            _localHttp.Dispose();
            _testHttp.Dispose();
            _queueSignal.Dispose();
            _spoolSignal.Dispose();
            _wakeSendSignal.Dispose();
            _ingestSignal.Dispose();
            _testEventSignal.Dispose();
        }
    }
}
