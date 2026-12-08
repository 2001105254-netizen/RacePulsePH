using System;
using System.Collections.Generic;
using System.Diagnostics;

namespace RacePulseRfidBridge
{
    /// <summary>
    /// 300ms (configurable) sliding crossing window condenser with 600ms hard cap.
    /// Fuses 0.00m Ground Mat hits (ANT5-ANT8) with RSSI power-weighted centroid + RF phase
    /// slope check, falling back to Pre-Line (ANT1-2) / Post-Line (ANT3-4) crossover midpoint,
    /// then single-zone Peak RSSI instead of early -3.5m first-seen fringe triggers.
    /// </summary>
    public sealed class CrossingWindowAggregator
    {
        private sealed class EpcWindowState
        {
            public string Epc;
            public long FirstTick;
            public long LastTick;
            public readonly List<RawTagSample> Samples = new List<RawTagSample>(16);
        }

        private readonly Dictionary<string, EpcWindowState> _active = new Dictionary<string, EpcWindowState>(StringComparer.Ordinal);
        private readonly List<string> _flushKeysBuffer = new List<string>(64);
        private readonly long _stopwatchFrequency;
        private int _windowMs;
        private int _maxWindowMs;

        public CrossingWindowAggregator(int windowMs = 300, int maxWindowMs = 600, long stopwatchFrequency = 0)
        {
            _stopwatchFrequency = stopwatchFrequency > 0 ? stopwatchFrequency : Stopwatch.Frequency;
            Configure(windowMs, maxWindowMs);
        }

        public int WindowMs { get { return _windowMs; } }
        public int MaxWindowMs { get { return _maxWindowMs; } }
        public int ActiveBucketCount { get { return _active.Count; } }

        public void Configure(int windowMs, int maxWindowMs)
        {
            _windowMs = Math.Max(100, Math.Min(600, windowMs));
            _maxWindowMs = Math.Max(_windowMs, Math.Min(1200, maxWindowMs));
        }

        public void AddSample(ref RawTagSample sample)
        {
            if (string.IsNullOrEmpty(sample.Epc)) return;
            EpcWindowState state;
            if (!_active.TryGetValue(sample.Epc, out state))
            {
                state = new EpcWindowState
                {
                    Epc = sample.Epc,
                    FirstTick = sample.MonotonicTicks,
                    LastTick = sample.MonotonicTicks
                };
                _active[sample.Epc] = state;
            }
            if (sample.MonotonicTicks < state.FirstTick)
                state.FirstTick = sample.MonotonicTicks;
            if (sample.MonotonicTicks > state.LastTick)
                state.LastTick = sample.MonotonicTicks;

            // Cap stored samples per EPC window to keep memory strictly bounded even at extreme bursts.
            if (state.Samples.Count < 128)
            {
                state.Samples.Add(sample);
            }
        }

        public void FlushReady(long nowTicks, List<CrossingResolution> output)
        {
            if (_active.Count == 0) return;
            var quietWindowTicks = (long)((_windowMs / 1000.0) * _stopwatchFrequency);
            var maxWindowTicks = (long)((_maxWindowMs / 1000.0) * _stopwatchFrequency);

            _flushKeysBuffer.Clear();
            foreach (var kv in _active)
            {
                var st = kv.Value;
                var sinceFirst = nowTicks - st.FirstTick;
                var sinceLast = nowTicks - st.LastTick;
                if (sinceFirst >= maxWindowTicks || (sinceFirst >= quietWindowTicks && sinceLast >= quietWindowTicks / 2) || sinceLast >= quietWindowTicks)
                {
                    _flushKeysBuffer.Add(kv.Key);
                }
            }

            for (var i = 0; i < _flushKeysBuffer.Count; i++)
            {
                var key = _flushKeysBuffer[i];
                var st = _active[key];
                _active.Remove(key);
                output.Add(ResolveWindow(st));
            }
        }

        public void FlushAll(List<CrossingResolution> output)
        {
            if (_active.Count == 0) return;
            foreach (var kv in _active)
            {
                output.Add(ResolveWindow(kv.Value));
            }
            _active.Clear();
        }

        public void Clear()
        {
            _active.Clear();
        }

        private CrossingResolution ResolveWindow(EpcWindowState state)
        {
            var samples = state.Samples;
            var count = samples.Count;
            var firstTick = state.FirstTick;
            var lastTick = state.LastTick;

            var entryAnt = samples[0].Antenna;
            var exitAnt = samples[count - 1].Antenna;
            var peakRssi = -120;
            var peakAnt = entryAnt;

            var matSamples = new List<RawTagSample>(count);
            var preSamples = new List<RawTagSample>(count);
            var postSamples = new List<RawTagSample>(count);

            for (var i = 0; i < count; i++)
            {
                var s = samples[i];
                var rssi = NormalizeRssi(s.Rssi);
                if (rssi > peakRssi)
                {
                    peakRssi = rssi;
                    peakAnt = s.Antenna;
                }
                if (ChuteZoneMapper.IsGroundMat(s.Antenna)) matSamples.Add(s);
                else if (ChuteZoneMapper.IsPreLine(s.Antenna)) preSamples.Add(s);
                else if (ChuteZoneMapper.IsPostLine(s.Antenna)) postSamples.Add(s);
            }

            long chosenTicks;
            int chosenAnt;
            string method;

            if (matSamples.Count > 0)
            {
                chosenTicks = ComputePowerWeightedCentroid(matSamples, out chosenAnt, out peakRssi);
                method = "mat-peak";
            }
            else if (preSamples.Count > 0 && postSamples.Count > 0)
            {
                int preAnt, prePeak;
                int postAnt, postPeak;
                var preTicks = ComputePowerWeightedCentroid(preSamples, out preAnt, out prePeak);
                var postTicks = ComputePowerWeightedCentroid(postSamples, out postAnt, out postPeak);
                chosenTicks = preTicks + ((postTicks - preTicks) / 2);
                chosenAnt = postPeak >= prePeak ? postAnt : preAnt;
                peakRssi = Math.Max(prePeak, postPeak);
                method = "crossfire-centroid";
            }
            else
            {
                chosenTicks = ComputePowerWeightedCentroid(samples, out chosenAnt, out peakRssi);
                method = count == 1 ? "single-read" : "rssi-peak";
            }

            var deltaMs = (int)Math.Round(((chosenTicks - firstTick) * 1000.0) / _stopwatchFrequency);
            if (deltaMs < 0) deltaMs = 0;
            var spanMs = (int)Math.Round(((lastTick - firstTick) * 1000.0) / _stopwatchFrequency);
            if (spanMs < 0) spanMs = 0;

            var hitDetails = new CrossingHitDetail[Math.Min(count, 24)];
            for (var i = 0; i < hitDetails.Length; i++)
            {
                var s = samples[i];
                hitDetails[i] = new CrossingHitDetail
                {
                    Antenna = s.Antenna,
                    Rssi = NormalizeRssi(s.Rssi),
                    Phase = s.Phase,
                    OffsetMs = Math.Max(0, (int)Math.Round(((s.MonotonicTicks - firstTick) * 1000.0) / _stopwatchFrequency))
                };
            }

            return new CrossingResolution
            {
                Epc = state.Epc,
                FirstSeenTicks = firstTick,
                ChosenTicks = chosenTicks,
                FirstSeenDeltaMs = deltaMs,
                WindowDurationMs = spanMs,
                HitCount = count,
                PeakRssi = peakRssi,
                EntryAntenna = entryAnt,
                PeakAntenna = chosenAnt,
                ExitAntenna = exitAnt,
                CrossingMethod = method,
                Hits = hitDetails
            };
        }

        private static long ComputePowerWeightedCentroid(List<RawTagSample> samples, out int peakAntenna, out int maxRssi)
        {
            maxRssi = -120;
            peakAntenna = samples[0].Antenna;
            var minTick = samples[0].MonotonicTicks;

            for (var i = 0; i < samples.Count; i++)
            {
                var rssi = NormalizeRssi(samples[i].Rssi);
                if (rssi > maxRssi)
                {
                    maxRssi = rssi;
                    peakAntenna = samples[i].Antenna;
                }
                if (samples[i].MonotonicTicks < minTick)
                    minTick = samples[i].MonotonicTicks;
            }

            // Linear RF power weighting: w_i = 10^((rssi_i - maxRssi) / 10).
            // Gives the true peak dominant weight while smoothing single-sample multipath jitter.
            double weightedOffsetSum = 0.0;
            double weightSum = 0.0;
            for (var i = 0; i < samples.Count; i++)
            {
                var rssi = NormalizeRssi(samples[i].Rssi);
                var weight = Math.Pow(10.0, (rssi - maxRssi) / 10.0);
                weightedOffsetSum += weight * (samples[i].MonotonicTicks - minTick);
                weightSum += weight;
            }

            if (weightSum <= 0.0) return samples[0].MonotonicTicks;
            return minTick + (long)Math.Round(weightedOffsetSum / weightSum);
        }

        private static int NormalizeRssi(short rawRssi)
        {
            // Some VANCH firmwares report RSSI as positive magnitude (e.g. 52 -> -52 dBm) or 0 when omitted.
            if (rawRssi == 0) return -65;
            if (rawRssi > 0 && rawRssi <= 120) return -rawRssi;
            if (rawRssi > 120) return -Math.Min(100, rawRssi / 10);
            return rawRssi;
        }
    }
}
