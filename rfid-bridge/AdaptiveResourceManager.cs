using System;
using System.Diagnostics;
using System.Runtime;
using System.Runtime.InteropServices;
using System.Threading;

namespace RacePulseRfidBridge
{
    /// <summary>
    /// Automatic CPU core and memory allocator for RacePulseTimingStation / RfidBridgeService.
    /// Keeps the laptop light in Standby and automatically escalates core affinity, thread
    /// priority, ring buffer size, and GC latency mode during Live Race or burst spikes,
    /// always bounded by physical free RAM and a user-configurable memory cap.
    /// </summary>
    public sealed class AdaptiveResourceManager
    {
        public const int IdleRingCapacity = 4096;
        public const int LiveRingCapacity = 65536;
        public const int BurstRingCapacity = 131072;
        public const long CriticalFreeRamFloorMb = 512;
        public const long LiveRingMinFreeRamMb = 2048;
        public const long BurstRingMinFreeRamMb = 4096;
        private const double CooldownSeconds = 30.0;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
        private struct MEMORYSTATUSEX
        {
            public uint dwLength;
            public uint dwMemoryLoad;
            public ulong ullTotalPhys;
            public ulong ullAvailPhys;
            public ulong ullTotalPageFile;
            public ulong ullAvailPageFile;
            public ulong ullTotalVirtual;
            public ulong ullAvailVirtual;
            public ulong ullAvailExtendedVirtual;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        private readonly object _applyLock = new object();
        private ResourceTier _activeTier = ResourceTier.Idle;
        private long _lastHighLoadTick;
        private long _assignedCoreMask;
        private int _pinnedThreadsCount;
        private GCLatencyMode _appliedGcMode = GCLatencyMode.Interactive;
        private ProcessPriorityClass _appliedPriority = ProcessPriorityClass.Normal;
        private string _lastSummary = "Idle (OS shared)";

        public ResourceTier ActiveTier { get { return _activeTier; } }
        public long AssignedCoreMask { get { return Interlocked.Read(ref _assignedCoreMask); } }
        public int PinnedThreadsCount { get { return Volatile.Read(ref _pinnedThreadsCount); } }
        public string AppliedGcLatencyMode { get { return _appliedGcMode.ToString(); } }
        public string LastSummary { get { return _lastSummary; } }

        public static long GetSystemFreeMemoryMb()
        {
            try
            {
                var status = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX)) };
                if (GlobalMemoryStatusEx(ref status))
                {
                    return (long)(status.ullAvailPhys / (1024UL * 1024UL));
                }
            }
            catch
            {
                // Fallback safely if OS probe is restricted.
            }
            return 4096;
        }

        public static long GetManagedMemoryMb()
        {
            try
            {
                return Math.Max(1, GC.GetTotalMemory(false) / (1024L * 1024L));
            }
            catch
            {
                return 0;
            }
        }

        /// <summary>
        /// Pure, deterministic allocation policy (100% unit-testable without OS mutation).
        /// </summary>
        public static ResourceAllocationDecision ComputeRecommendedDecision(
            ResourceAllocationMode mode,
            bool autoCoreAllocation,
            bool autoMemoryAllocation,
            int maxMemoryCapMb,
            BridgeOperatingMode operatingMode,
            int rawReadsPerSecond,
            double ringFillRatio,
            int pendingQueueCount,
            int logicalCores,
            long systemFreeMemoryMb,
            long managedMemoryMb)
        {
            var safeCapMb = Math.Max(128, Math.Min(4096, maxMemoryCapMb));
            var decision = new ResourceAllocationDecision
            {
                Tier = ResourceTier.Idle,
                PinDedicatedCores = false,
                AssignedCoreMask = 0,
                TargetRingCapacity = IdleRingCapacity,
                UseSustainedLowLatencyGc = false,
                RaiseProcessPriorityHigh = false,
                RaiseProcessPriorityAboveNormal = false,
                Reason = "Standby / OS default"
            };

            if (mode == ResourceAllocationMode.OsDefault)
            {
                decision.Reason = "OS Default profile active";
                return decision;
            }

            var isBurstLoad = rawReadsPerSecond >= 500 || ringFillRatio >= 0.60 || pendingQueueCount >= 1000;
            var isElevatedLoad = operatingMode == BridgeOperatingMode.ArmedCapture ||
                                 rawReadsPerSecond >= 150 ||
                                 ringFillRatio >= 0.50 ||
                                 pendingQueueCount >= 500;

            if (mode == ResourceAllocationMode.MaxPerformance)
            {
                decision.Tier = isBurstLoad ? ResourceTier.BurstBoost : ResourceTier.LiveReady;
                decision.Reason = "Always Max Performance profile";
            }
            else
            {
                if (operatingMode == BridgeOperatingMode.Standby && pendingQueueCount < 100 && rawReadsPerSecond < 50)
                {
                    decision.Tier = ResourceTier.Idle;
                    decision.Reason = "Standby (auto-idle)";
                    return decision;
                }
                if (isBurstLoad)
                {
                    decision.Tier = ResourceTier.BurstBoost;
                    decision.Reason = "Auto-escalated for high burst load";
                }
                else if (isElevatedLoad)
                {
                    decision.Tier = ResourceTier.LiveReady;
                    decision.Reason = "Auto-escalated for Live Race";
                }
                else
                {
                    decision.Tier = ResourceTier.Idle;
                    decision.Reason = "Calm load (OS shared)";
                    return decision;
                }
            }

            // CPU Core Allocation Policy
            if (autoCoreAllocation || mode == ResourceAllocationMode.MaxPerformance)
            {
                if (logicalCores <= 2)
                {
                    // Never hard-pin on dual-core CPUs; only raise priority so UI/browser stays responsive.
                    decision.PinDedicatedCores = false;
                    decision.AssignedCoreMask = 0;
                    decision.RaiseProcessPriorityAboveNormal = true;
                }
                else if (logicalCores <= 7)
                {
                    decision.PinDedicatedCores = true;
                    // Reserve Cores 1, 2, 3 (bitmask 0b1110 = 14); leave Core 0 for UI/OS.
                    decision.AssignedCoreMask = (1L << 1) | (1L << 2) | (1L << 3);
                    decision.RaiseProcessPriorityHigh = true;
                }
                else
                {
                    decision.PinDedicatedCores = true;
                    // Use even-numbered physical core stride (Cores 2, 4, 6) leaving Core 0 + odd siblings + upper cores free for Chrome/Node.
                    decision.AssignedCoreMask = (1L << 2) | (1L << 4) | (1L << 6);
                    decision.RaiseProcessPriorityHigh = true;
                }
            }

            // Memory Allocation & GC Latency Policy (strict RAM safety bounds)
            var ramHealthyForGc = systemFreeMemoryMb >= CriticalFreeRamFloorMb &&
                                  managedMemoryMb < (long)(safeCapMb * 0.75);

            if (autoMemoryAllocation || mode == ResourceAllocationMode.MaxPerformance)
            {
                if (systemFreeMemoryMb < CriticalFreeRamFloorMb)
                {
                    decision.TargetRingCapacity = IdleRingCapacity;
                    decision.UseSustainedLowLatencyGc = false;
                    decision.Reason += " (RAM safety guard active)";
                }
                else if (decision.Tier == ResourceTier.BurstBoost && systemFreeMemoryMb >= BurstRingMinFreeRamMb)
                {
                    decision.TargetRingCapacity = BurstRingCapacity;
                    decision.UseSustainedLowLatencyGc = ramHealthyForGc;
                }
                else if (systemFreeMemoryMb >= LiveRingMinFreeRamMb)
                {
                    decision.TargetRingCapacity = LiveRingCapacity;
                    decision.UseSustainedLowLatencyGc = ramHealthyForGc && (decision.Tier == ResourceTier.BurstBoost || mode == ResourceAllocationMode.MaxPerformance);
                }
                else
                {
                    decision.TargetRingCapacity = LiveRingCapacity / 2; // 32,768 compromise tier on 1-2GB free systems
                    decision.UseSustainedLowLatencyGc = false;
                }
            }

            return decision;
        }

        public ResourceAllocationDecision ApplyDynamicAllocation(
            BridgeConfig config,
            BridgeOperatingMode operatingMode,
            int rawReadsPerSecond,
            double ringFillRatio,
            int pendingQueueCount,
            ElasticSpscRing<RawTagSample> ingestRing,
            int processorOsThreadId,
            int ioOsThreadId,
            int ingestOsThreadId)
        {
            var mode = config != null ? config.ResourceMode : ResourceAllocationMode.Auto;
            var autoCore = config == null || config.AutoCoreAllocation;
            var autoMem = config == null || config.AutoMemoryAllocation;
            var capMb = config != null ? config.MaxMemoryCapMb : 512;

            var logicalCores = Math.Max(1, Environment.ProcessorCount);
            var freeRamMb = GetSystemFreeMemoryMb();
            var managedMb = GetManagedMemoryMb();

            var decision = ComputeRecommendedDecision(
                mode, autoCore, autoMem, capMb,
                operatingMode, rawReadsPerSecond, ringFillRatio, pendingQueueCount,
                logicalCores, freeRamMb, managedMb);

            var nowTick = Stopwatch.GetTimestamp();
            lock (_applyLock)
            {
                // Cooldown hysteresis: avoid rapid down-stepping during Auto bursts
                if (mode == ResourceAllocationMode.Auto && decision.Tier < _activeTier && operatingMode != BridgeOperatingMode.Standby)
                {
                    var elapsedSec = (nowTick - _lastHighLoadTick) / (double)Stopwatch.Frequency;
                    if (elapsedSec < CooldownSeconds)
                    {
                        return decision;
                    }
                }
                if (decision.Tier > ResourceTier.Idle)
                {
                    _lastHighLoadTick = nowTick;
                }

                var previousTier = _activeTier;
                _activeTier = decision.Tier;

                // 1. Elastic ring buffer scaling
                if (ingestRing != null)
                {
                    if (decision.TargetRingCapacity > ingestRing.Capacity)
                    {
                        ingestRing.TryExpandCapacity(decision.TargetRingCapacity);
                    }
                    else if (decision.Tier == ResourceTier.Idle && operatingMode == BridgeOperatingMode.Standby)
                    {
                        ingestRing.TryShrinkWhenIdle(IdleRingCapacity);
                    }
                }

                // 2. Process priority scaling
                var targetPriority = decision.RaiseProcessPriorityHigh
                    ? ProcessPriorityClass.High
                    : decision.RaiseProcessPriorityAboveNormal
                        ? ProcessPriorityClass.AboveNormal
                        : ProcessPriorityClass.Normal;
                if (targetPriority != _appliedPriority)
                {
                    try
                    {
                        using (var proc = Process.GetCurrentProcess())
                        {
                            proc.PriorityClass = targetPriority;
                            _appliedPriority = targetPriority;
                        }
                    }
                    catch
                    {
                        // Non-fatal if Windows permissions disallow High priority.
                    }
                }

                // 3. Dedicated core affinity (strictly intersected with legal Process.ProcessorAffinity)
                ApplyThreadAffinitiesLocked(decision, logicalCores, ingestOsThreadId, processorOsThreadId, ioOsThreadId);

                // 4. GC latency mode (with safe Standby cleanup)
                var targetGc = decision.UseSustainedLowLatencyGc ? GCLatencyMode.SustainedLowLatency : GCLatencyMode.Interactive;
                if (targetGc != _appliedGcMode)
                {
                    try
                    {
                        GCSettings.LatencyMode = targetGc;
                        _appliedGcMode = targetGc;
                    }
                    catch
                    {
                        _appliedGcMode = GCSettings.LatencyMode;
                    }
                }

                if (previousTier > ResourceTier.Idle && decision.Tier == ResourceTier.Idle && operatingMode == BridgeOperatingMode.Standby)
                {
                    try
                    {
                        GC.Collect(2, GCCollectionMode.Optimized, false);
                    }
                    catch { }
                }

                _lastSummary = decision.Tier + " · " + decision.Reason;
            }

            return decision;
        }

        public static int GetCurrentOsThreadId()
        {
            try { return unchecked((int)GetCurrentThreadId()); }
            catch { return 0; }
        }

        private void ApplyThreadAffinitiesLocked(
            ResourceAllocationDecision decision,
            int logicalCores,
            int ingestOsThreadId,
            int processorOsThreadId,
            int ioOsThreadId)
        {
            try
            {
                using (var proc = Process.GetCurrentProcess())
                {
                    var allowedMask = proc.ProcessorAffinity.ToInt64();
                    if (!decision.PinDedicatedCores || decision.AssignedCoreMask == 0)
                    {
                        SetThreadMaskSafe(proc, ingestOsThreadId, allowedMask);
                        SetThreadMaskSafe(proc, processorOsThreadId, allowedMask);
                        SetThreadMaskSafe(proc, ioOsThreadId, allowedMask);
                        Interlocked.Exchange(ref _assignedCoreMask, 0);
                        Volatile.Write(ref _pinnedThreadsCount, 0);
                        return;
                    }

                    long cIngest, cProc, cIo;
                    if (logicalCores >= 8)
                    {
                        cIngest = (1L << 2) & allowedMask;
                        cProc = (1L << 4) & allowedMask;
                        cIo = (1L << 6) & allowedMask;
                    }
                    else
                    {
                        cIngest = (1L << 1) & allowedMask;
                        cProc = (1L << 2) & allowedMask;
                        cIo = (1L << 3) & allowedMask;
                    }

                    var pinned = 0;
                    if (cIngest != 0 && SetThreadMaskSafe(proc, ingestOsThreadId, cIngest)) pinned++;
                    if (cProc != 0 && SetThreadMaskSafe(proc, processorOsThreadId, cProc)) pinned++;
                    if (cIo != 0 && SetThreadMaskSafe(proc, ioOsThreadId, cIo)) pinned++;

                    Interlocked.Exchange(ref _assignedCoreMask, cIngest | cProc | cIo);
                    Volatile.Write(ref _pinnedThreadsCount, pinned);
                }
            }
            catch
            {
                // Never fail timing pipeline on OS affinity restrictions.
            }
        }

        private static bool SetThreadMaskSafe(Process proc, int osThreadId, long mask)
        {
            if (osThreadId <= 0 || mask == 0) return false;
            try
            {
                foreach (ProcessThread pt in proc.Threads)
                {
                    if (pt.Id == osThreadId)
                    {
                        pt.ProcessorAffinity = new IntPtr(mask);
                        return true;
                    }
                }
            }
            catch
            {
                return false;
            }
            return false;
        }
    }
}
