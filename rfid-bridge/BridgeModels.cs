using System;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace RacePulseRfidBridge
{
    public enum BridgeOperatingMode
    {
        Standby = 0,
        AlignmentTest = 1,
        ArmedCapture = 2
    }

    public enum ResourceAllocationMode
    {
        Auto = 0,
        MaxPerformance = 1,
        OsDefault = 2
    }

    public enum ResourceTier
    {
        Idle = 0,
        LiveReady = 1,
        BurstBoost = 2
    }

    public enum ChuteZoneKind
    {
        Unknown = 0,
        PreLineLeft = 1,
        PreLineRight = 2,
        PostLineLeft = 3,
        PostLineRight = 4,
        FinishMat = 5
    }

    public static class ChuteZoneMapper
    {
        public static ChuteZoneKind Classify(int antenna)
        {
            switch (antenna)
            {
                case 1: return ChuteZoneKind.PreLineLeft;
                case 2: return ChuteZoneKind.PreLineRight;
                case 3: return ChuteZoneKind.PostLineLeft;
                case 4: return ChuteZoneKind.PostLineRight;
                case 5:
                case 6:
                case 7:
                case 8: return ChuteZoneKind.FinishMat;
                default: return ChuteZoneKind.Unknown;
            }
        }

        public static string FriendlyLabel(int antenna)
        {
            switch (antenna)
            {
                case 1: return "Before Line Left (ANT1)";
                case 2: return "Before Line Right (ANT2)";
                case 3: return "After Line Left (ANT3)";
                case 4: return "After Line Right (ANT4)";
                case 5: return "Finish Mat 1 (ANT5)";
                case 6: return "Finish Mat 2 (ANT6)";
                case 7: return "Finish Mat 3 (ANT7)";
                case 8: return "Finish Mat 4 (ANT8)";
                default: return "Zone " + antenna;
            }
        }

        public static bool IsGroundMat(int antenna)
        {
            return antenna >= 5 && antenna <= 8;
        }

        public static bool IsPreLine(int antenna)
        {
            return antenna == 1 || antenna == 2;
        }

        public static bool IsPostLine(int antenna)
        {
            return antenna == 3 || antenna == 4;
        }
    }

    /// <summary>
    /// Value-type raw tag sample passed through the lock-free SPSC ring from the
    /// Vup.dll TCP callback thread to the Crossing Engine with minimal GC pressure.
    /// </summary>
    public struct RawTagSample
    {
        public string Epc;
        public byte Antenna;
        public short Rssi;
        public short Phase;
        public int Frequency;
        public long MonotonicTicks;
    }

    public sealed class CrossingHitDetail
    {
        public int Antenna { get; set; }
        public int Rssi { get; set; }
        public int Phase { get; set; }
        public int OffsetMs { get; set; }
    }

    public sealed class CrossingResolution
    {
        public string Epc { get; set; } = "";
        public long FirstSeenTicks { get; set; }
        public long ChosenTicks { get; set; }
        public int FirstSeenDeltaMs { get; set; }
        public int WindowDurationMs { get; set; }
        public int HitCount { get; set; }
        public int PeakRssi { get; set; }
        public int EntryAntenna { get; set; }
        public int PeakAntenna { get; set; }
        public int ExitAntenna { get; set; }
        public string CrossingMethod { get; set; } = "first-seen";
        public CrossingHitDetail[] Hits { get; set; } = new CrossingHitDetail[0];
    }

    public sealed class CrossingDecisionRecord
    {
        public string Epc { get; set; } = "";
        public string FirstSeenUtc { get; set; } = "";
        public string ChosenUtc { get; set; } = "";
        public int FirstSeenDeltaMs { get; set; }
        public int WindowDurationMs { get; set; }
        public int HitCount { get; set; }
        public int PeakRssi { get; set; }
        public int EntryAntenna { get; set; }
        public int PeakAntenna { get; set; }
        public int ExitAntenna { get; set; }
        public string CrossingMethod { get; set; } = "first-seen";
        public CrossingHitDetail[] Hits { get; set; } = new CrossingHitDetail[0];
    }

    public sealed class TestChipReadEventArgs : EventArgs
    {
        public string Epc { get; set; } = "";
        public int Antenna { get; set; }
        public ChuteZoneKind Zone { get; set; }
        public int Rssi { get; set; }
        public int Phase { get; set; }
        public int Frequency { get; set; }
        public long MonotonicTicks { get; set; }
        public bool IsLockedTestChip { get; set; }
    }

    public sealed class ResourceAllocationDecision
    {
        public ResourceTier Tier { get; set; }
        public bool PinDedicatedCores { get; set; }
        public long AssignedCoreMask { get; set; }
        public int TargetRingCapacity { get; set; }
        public bool UseSustainedLowLatencyGc { get; set; }
        public bool RaiseProcessPriorityHigh { get; set; }
        public bool RaiseProcessPriorityAboveNormal { get; set; }
        public string Reason { get; set; } = "";
    }

    public sealed class ResourceTelemetrySnapshot
    {
        public ResourceAllocationMode Mode { get; set; }
        public ResourceTier ActiveTier { get; set; }
        public int LogicalCores { get; set; }
        public long AssignedCoreMask { get; set; }
        public int PinnedThreadsCount { get; set; }
        public int IngestRingCapacity { get; set; }
        public int IngestRingOccupancy { get; set; }
        public long IngestRingDrops { get; set; }
        public int RawReadsPerSecond { get; set; }
        public long ManagedMemoryMb { get; set; }
        public long SystemFreeMemoryMb { get; set; }
        public int MaxMemoryCapMb { get; set; }
        public string GcLatencyMode { get; set; } = "Interactive";
        public double ReaderTempCelsius { get; set; }
        public string StatusSummary { get; set; } = "";
    }

    /// <summary>
    /// On-disk settings shared by the console bridge and Timing Station.
    /// It contains reader and delivery settings only; it never stores chip data.
    /// </summary>
    public sealed class BridgeConfig
    {
        public string ReaderId { get; set; } = "reader-1";
        public string ReaderIp { get; set; } = "192.168.0.128";
        public int ReaderPort { get; set; } = 1969;
        public int[] Antennas { get; set; } = new[] { 1, 2 };
        public int[] AntennaPowersDbm { get; set; } = new int[0];
        public string RacePulseEndpoint { get; set; } = "http://127.0.0.1:3000/api/rfid-events";
        public int DedupeMilliseconds { get; set; } = 4000;
        public bool DedupeAcrossAntennas { get; set; } = true;
        public string StationProfile { get; set; } = "finish-standard";
        public string ReaderProfile { get; set; } = "finish";
        public string BridgeKey { get; set; } = "";
        public string RaceId { get; set; } = "";
        public string SpoolDirectory { get; set; } = "";
        public string UsbMirrorDirectory { get; set; } = "";
        public bool CrossingWindowEnabled { get; set; } = false;
        public int CrossingWindowMs { get; set; } = 300;
        public int CrossingWindowMaxMs { get; set; } = 600;
        public string LockedTestChipEpc { get; set; } = "";
        public string[] SavedTestChipEpcs { get; set; } = new string[0];
        public bool StartInStandby { get; set; } = true;
        public ResourceAllocationMode ResourceMode { get; set; } = ResourceAllocationMode.Auto;
        public bool AutoCoreAllocation { get; set; } = true;
        public bool AutoMemoryAllocation { get; set; } = true;
        public int MaxMemoryCapMb { get; set; } = 512;

        public static string GenerateSecureBridgeKey()
        {
            var bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(bytes);
            }
            var sb = new StringBuilder(64);
            foreach (var b in bytes)
                sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        public static void Validate(BridgeConfig config)
        {
            if (config == null || string.IsNullOrWhiteSpace(config.ReaderIp) || string.IsNullOrWhiteSpace(config.RacePulseEndpoint))
                throw new InvalidOperationException("Reader IP and RacePulse endpoint are required.");
            Uri endpointUri;
            if (!Uri.TryCreate(config.RacePulseEndpoint.Trim(), UriKind.Absolute, out endpointUri) ||
                (endpointUri.Scheme != Uri.UriSchemeHttp && endpointUri.Scheme != Uri.UriSchemeHttps))
                throw new InvalidOperationException("RacePulse endpoint must be a valid http:// or https:// URL.");
            if (!string.IsNullOrWhiteSpace(config.BridgeKey) && config.BridgeKey.Trim().Length < 32)
                throw new InvalidOperationException("Bridge key must be at least 32 characters when configured.");
            if (!string.IsNullOrWhiteSpace(config.RaceId) && !Regex.IsMatch(config.RaceId.Trim(), "^[a-zA-Z0-9_-]{1,128}$"))
                throw new InvalidOperationException("Race ID may contain only letters, digits, underscores, and hyphens (max 128 chars).");
            if (config.ReaderPort < 1 || config.ReaderPort > 65535)
                throw new InvalidOperationException("Reader port must be between 1 and 65535.");
            if (config.Antennas == null || config.Antennas.Length == 0 || config.Antennas.Any(antenna => antenna < 1 || antenna > 8))
                throw new InvalidOperationException("Select at least one antenna from ANT1 through ANT8.");
            if (config.DedupeMilliseconds < 250)
                throw new InvalidOperationException("Duplicate guard must be at least 250 milliseconds.");
            if (config.CrossingWindowMs < 100 || config.CrossingWindowMs > 600)
                config.CrossingWindowMs = 300;
            if (config.CrossingWindowMaxMs < config.CrossingWindowMs || config.CrossingWindowMaxMs > 1200)
                config.CrossingWindowMaxMs = Math.Max(600, config.CrossingWindowMs * 2);
            if (config.MaxMemoryCapMb < 128 || config.MaxMemoryCapMb > 4096)
                config.MaxMemoryCapMb = 512;
        }

        public static void ValidateForDelivery(BridgeConfig config)
        {
            Validate(config);
            if (string.IsNullOrWhiteSpace(config.BridgeKey) || config.BridgeKey.Trim().Length < 32)
                throw new InvalidOperationException("Bridge key (32+ characters) is required before starting RFID delivery.");
            var endpointUri = new Uri(config.RacePulseEndpoint.Trim(), UriKind.Absolute);
            if (endpointUri.Scheme == Uri.UriSchemeHttp && !endpointUri.IsLoopback && !IsPrivateLanHost(endpointUri.Host))
                throw new InvalidOperationException("Plain HTTP endpoints are allowed only on localhost or private LAN addresses; use HTTPS for remote hosts.");
        }

        public static bool IsLocalOrPrivateUri(string url)
        {
            Uri uri;
            if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url.Trim(), UriKind.Absolute, out uri))
                return false;
            return uri.IsLoopback || IsPrivateLanHost(uri.Host);
        }

        private static bool IsPrivateLanHost(string host)
        {
            IPAddress address;
            if (!IPAddress.TryParse(host, out address) || address.AddressFamily != AddressFamily.InterNetwork)
                return false;
            var bytes = address.GetAddressBytes();
            return bytes[0] == 10 ||
                   (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) ||
                   (bytes[0] == 192 && bytes[1] == 168);
        }
    }

    public sealed class BridgeEvent
    {
        public string Id { get; set; }
        public string Epc { get; set; }
        public int Antenna { get; set; }
        public string Timestamp { get; set; }
        public long ReaderSequence { get; set; }
        public string MonotonicTicks { get; set; }
        public string MonotonicFrequency { get; set; }
        public string ClockSource { get; set; } = "bridge-receipt";
        public int PeakRssi { get; set; }
        public int HitCount { get; set; }
        public int EntryAntenna { get; set; }
        public int PeakAntenna { get; set; }
        public int ExitAntenna { get; set; }
        public string CrossingMethod { get; set; }
        public int FirstSeenDeltaMs { get; set; }
        public string ReaderId { get; set; }
    }

    public enum BridgeLogCategory
    {
        System,
        Reader,
        Scan,
        Delivery,
        Server,
        Warning,
        Error
    }

    public sealed class BridgeLogEventArgs : EventArgs
    {
        public BridgeLogEventArgs(string message, bool isError = false)
            : this(message, isError ? BridgeLogCategory.Error : BridgeLogCategory.System, 0)
        {
        }

        public BridgeLogEventArgs(string message, BridgeLogCategory category, int antenna = 0)
        {
            Message = message;
            Category = category;
            Antenna = antenna;
            IsError = category == BridgeLogCategory.Error;
        }

        public string Message { get; private set; }
        public bool IsError { get; private set; }
        public BridgeLogCategory Category { get; private set; }
        public int Antenna { get; private set; }
    }

    public sealed class TagReadEventArgs : EventArgs
    {
        public TagReadEventArgs(BridgeEvent read)
        {
            Read = read;
        }

        public BridgeEvent Read { get; private set; }
    }

    public sealed class ReaderConnectionTestResult
    {
        public bool Success { get; set; }
        public string Message { get; set; }
        public string ReaderVersion { get; set; } = "";
        public int DetectedAntennaPorts { get; set; }
        public int[] AntennaPowersDbm { get; set; } = new int[0];
        public int[] ConfiguredAntennas { get; set; } = new int[0];
        public double ReaderTempCelsius { get; set; }
    }

    public enum BridgeHealthState
    {
        Stopped,
        Connecting,
        Connected,
        WaitingForRace,
        Reconnecting,
        AuthError,
        EndpointError
    }

    public sealed class BridgeHealthEventArgs : EventArgs
    {
        public BridgeHealthEventArgs(BridgeHealthState state, string detail, int pendingCount, int deadLetterCount)
        {
            State = state;
            Detail = detail ?? string.Empty;
            PendingCount = pendingCount;
            DeadLetterCount = deadLetterCount;
        }

        public BridgeHealthState State { get; private set; }
        public string Detail { get; private set; }
        public int PendingCount { get; private set; }
        public int DeadLetterCount { get; private set; }
    }

    public sealed class BridgeQueueCounts
    {
        public int PendingCount { get; set; }
        public int DeadLetterCount { get; set; }
        public int TotalCount { get { return PendingCount + DeadLetterCount; } }
    }

    public sealed class BridgeQueueResetResult
    {
        public int ClearedPendingCount { get; set; }
        public int ClearedDeadLetterCount { get; set; }
        public int TotalCleared { get { return ClearedPendingCount + ClearedDeadLetterCount; } }
    }

    public sealed class BridgeSpoolFlushProgress
    {
        public int TotalCandidateCount { get; set; }
        public int DeliveredCount { get; set; }
        public int SkippedAlreadySentCount { get; set; }
        public int FailedCount { get; set; }
        public string StatusMessage { get; set; } = "";
    }

    public sealed class BridgeWaveTimingSettings
    {
        public int PreStartLeadMinutes { get; set; } = 5;
        public bool AutoArmStartRfid { get; set; } = true;
        public int AutoArmLeadSeconds { get; set; } = 5;
        public int LateStartWindowMinutes { get; set; } = 10;
        public bool AutoArmFinishAfterLateWindow { get; set; } = true;
        public int? MinExpectedFinishMinutes { get; set; }
    }

    public sealed class BridgeSpoolFlushResult
    {
        public int TotalCandidateCount { get; set; }
        public int DeliveredCount { get; set; }
        public int SkippedAlreadySentCount { get; set; }
        public int FailedCount { get; set; }
        public bool Cancelled { get; set; }
        public bool SpoolPreserved { get; set; } = true;
        public string StoppedReason { get; set; } = "";
    }
}
