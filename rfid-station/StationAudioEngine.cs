using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
#if USE_NAUDIO
using NAudio.Wave;
using NAudio.Wave.SampleProviders;
#endif

namespace RacePulseTimingStation
{
    /// <summary>
    /// Stereo per-antenna audio synthesizer for Test Chip chute alignment.
    /// Supports NAudio 2.2.1 (WaveOutEvent + MixingSampleProvider when built with -p:UseNAudio=true)
    /// and a built-in native winmm.dll 44.1kHz stereo mixer with identical raised-cosine stereo tones,
    /// Left/Center/Right panning, Solo/Mute, and RSSI Geiger pulse cadence.
    /// </summary>
    internal sealed class StationAudioEngine : IDisposable
    {
        private const int SampleRate = 44100;
        private const int Channels = 2;

        private readonly object _initLock = new object();
        private readonly float[][] _antennaBuffers = new float[9][];
        private readonly bool[] _muted = new bool[9];
        private readonly long[] _lastPlayTicks = new long[9];
        private int _soloAntenna;
        private volatile bool _audioEnabled = true;
        private volatile float _masterGain = 0.65F;
        private bool _audioUnavailable;
        private bool _disposed;

#if USE_NAUDIO
        private sealed class PrebakedStereoSampleProvider : ISampleProvider
        {
            private readonly float[] _samples;
            private readonly float _gain;
            private int _position;

            public PrebakedStereoSampleProvider(float[] stereoSamples, float gain)
            {
                _samples = stereoSamples;
                _gain = gain;
                WaveFormat = WaveFormat.CreateIeeeFloatWaveFormat(SampleRate, Channels);
            }

            public WaveFormat WaveFormat { get; private set; }

            public int Read(float[] buffer, int offset, int count)
            {
                var available = _samples.Length - _position;
                if (available <= 0) return 0;
                var toCopy = Math.Min(available, count);
                for (var i = 0; i < toCopy; i++)
                {
                    buffer[offset + i] = _samples[_position + i] * _gain;
                }
                _position += toCopy;
                return toCopy;
            }
        }

        private WaveOutEvent _outputDevice;
        private MixingSampleProvider _mixer;
#else
        private sealed class ActiveVoice
        {
            public float[] Samples;
            public float Gain;
            public int Position;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WAVEFORMATEX
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WAVEHDR
        {
            public IntPtr lpData;
            public uint dwBufferLength;
            public uint dwBytesRecorded;
            public IntPtr dwUser;
            public uint dwFlags;
            public uint dwLoops;
            public IntPtr lpNext;
            public IntPtr reserved;
        }

        private const uint CALLBACK_NULL = 0x00000000;
        private const uint WHDR_DONE = 0x00000001;

        [DllImport("winmm.dll")]
        private static extern uint waveOutOpen(out IntPtr hWaveOut, uint uDeviceID, ref WAVEFORMATEX lpFormat, IntPtr dwCallback, IntPtr dwInstance, uint fdwOpen);
        [DllImport("winmm.dll")]
        private static extern uint waveOutPrepareHeader(IntPtr hWaveOut, IntPtr lpWaveOutHdr, uint uSize);
        [DllImport("winmm.dll")]
        private static extern uint waveOutUnprepareHeader(IntPtr hWaveOut, IntPtr lpWaveOutHdr, uint uSize);
        [DllImport("winmm.dll")]
        private static extern uint waveOutWrite(IntPtr hWaveOut, IntPtr lpWaveOutHdr, uint uSize);
        [DllImport("winmm.dll")]
        private static extern uint waveOutReset(IntPtr hWaveOut);
        [DllImport("winmm.dll")]
        private static extern uint waveOutClose(IntPtr hWaveOut);

        private readonly object _voicesLock = new object();
        private readonly List<ActiveVoice> _voices = new List<ActiveVoice>(16);
        private IntPtr _hWaveOut = IntPtr.Zero;
        private Thread _mixThread;
        private volatile bool _mixRunning;
#endif

        public StationAudioEngine()
        {
            PrebakeZoneTones();
        }

        public bool AudioEnabled
        {
            get { return _audioEnabled; }
            set { _audioEnabled = value; }
        }

        public float MasterGain
        {
            get { return _masterGain; }
            set { _masterGain = Math.Max(0.05F, Math.Min(1.0F, value)); }
        }

        public int SoloAntenna
        {
            get { return Volatile.Read(ref _soloAntenna); }
            set { Volatile.Write(ref _soloAntenna, value >= 1 && value <= 8 ? value : 0); }
        }

        public bool IsAudioUnavailable { get { return _audioUnavailable; } }

        public bool IsMuted(int antenna)
        {
            return antenna >= 1 && antenna <= 8 && _muted[antenna];
        }

        public void SetMuted(int antenna, bool muted)
        {
            if (antenna >= 1 && antenna <= 8) _muted[antenna] = muted;
        }

        public static string DescribeTone(int antenna)
        {
            switch (antenna)
            {
                case 1: return "440 Hz (A4) · Left";
                case 2: return "554 Hz (C#5) · Right";
                case 3: return "659 Hz (E5 2x) · Left";
                case 4: return "880 Hz (A5 2x) · Right";
                case 5: return "330 + 1046 Hz Chime · Center";
                case 6: return "349 + 1046 Hz Chime · Center";
                case 7: return "370 + 1046 Hz Chime · Center";
                case 8: return "392 + 1046 Hz Chime · Center";
                default: return "500 Hz · Center";
            }
        }

        /// <summary>
        /// Smooth RSSI Geiger pulse interval: 320ms at weak fringe (-72 dBm) down to 55ms at strong core (-48 dBm).
        /// </summary>
        public static int ComputeGeigerIntervalMs(int rssiDbm)
        {
            var clamped = Math.Max(-72, Math.Min(-48, rssiDbm));
            var t = (clamped - (-72.0)) / 24.0;
            return (int)Math.Round(320.0 - (t * (320.0 - 55.0)));
        }

        public void PlayZoneTone(int antenna, int rssiDbm = -55, bool bypassThrottle = false)
        {
            if (_disposed || !_audioEnabled || _audioUnavailable) return;
            if (antenna < 1 || antenna > 8) return;

            var solo = SoloAntenna;
            if (!bypassThrottle)
            {
                if (solo > 0 && solo != antenna) return;
                if (_muted[antenna]) return;

                var minIntervalMs = ComputeGeigerIntervalMs(rssiDbm);
                var nowTicks = Stopwatch.GetTimestamp();
                var prevTicks = Interlocked.Read(ref _lastPlayTicks[antenna]);
                if (prevTicks > 0 && (nowTicks - prevTicks) * 1000.0 / Stopwatch.Frequency < minIntervalMs)
                    return;
                Interlocked.Exchange(ref _lastPlayTicks[antenna], nowTicks);
            }

            EnsureOutputDeviceStarted();
            if (_audioUnavailable) return;

            var buf = _antennaBuffers[antenna];
            if (buf == null) return;
            try
            {
#if USE_NAUDIO
                if (_mixer != null)
                    _mixer.AddMixerInput(new PrebakedStereoSampleProvider(buf, _masterGain));
#else
                lock (_voicesLock)
                {
                    if (_voices.Count < 16)
                        _voices.Add(new ActiveVoice { Samples = buf, Gain = _masterGain, Position = 0 });
                }
#endif
            }
            catch
            {
                // Never throw from audio feedback into RFID path.
            }
        }

        private void EnsureOutputDeviceStarted()
        {
            if (_audioUnavailable || _disposed) return;
#if USE_NAUDIO
            if (_mixer != null) return;
            lock (_initLock)
            {
                if (_mixer != null || _audioUnavailable || _disposed) return;
                try
                {
                    var format = WaveFormat.CreateIeeeFloatWaveFormat(SampleRate, Channels);
                    var mixer = new MixingSampleProvider(format) { ReadFully = true };
                    var device = new WaveOutEvent { DesiredLatency = 65 };
                    device.Init(mixer);
                    device.Play();
                    _mixer = mixer;
                    _outputDevice = device;
                }
                catch
                {
                    _audioUnavailable = true;
                }
            }
#else
            if (_mixRunning) return;
            lock (_initLock)
            {
                if (_mixRunning || _audioUnavailable || _disposed) return;
                try
                {
                    var fmt = new WAVEFORMATEX
                    {
                        wFormatTag = 1, // PCM
                        nChannels = Channels,
                        nSamplesPerSec = SampleRate,
                        wBitsPerSample = 16,
                        nBlockAlign = Channels * 2,
                        nAvgBytesPerSec = SampleRate * Channels * 2,
                        cbSize = 0
                    };
                    IntPtr handle;
                    var rc = waveOutOpen(out handle, 0xFFFFFFFFu, ref fmt, IntPtr.Zero, IntPtr.Zero, CALLBACK_NULL);
                    if (rc != 0 || handle == IntPtr.Zero)
                    {
                        _audioUnavailable = true;
                        return;
                    }
                    _hWaveOut = handle;
                    _mixRunning = true;
                    _mixThread = new Thread(WinMmMixerLoop)
                    {
                        Name = "RacePulse-StereoAudio",
                        IsBackground = true
                    };
                    _mixThread.Start();
                }
                catch
                {
                    _audioUnavailable = true;
                }
            }
#endif
        }

#if !USE_NAUDIO
        private void WinMmMixerLoop()
        {
            const int bufferCount = 3;
            const int framesPerChunk = 1024; // ~23ms low-latency stereo chunks
            const int samplesPerChunk = framesPerChunk * Channels;
            const int bytesPerChunk = samplesPerChunk * 2;
            var hdrSize = (uint)Marshal.SizeOf(typeof(WAVEHDR));

            var pcmBuffers = new short[bufferCount][];
            var pcmPins = new GCHandle[bufferCount];
            var hdrPtrs = new IntPtr[bufferCount];
            var inFlight = new bool[bufferCount];
            var mixFloat = new float[samplesPerChunk];

            try
            {
                for (var i = 0; i < bufferCount; i++)
                {
                    pcmBuffers[i] = new short[samplesPerChunk];
                    pcmPins[i] = GCHandle.Alloc(pcmBuffers[i], GCHandleType.Pinned);
                    hdrPtrs[i] = Marshal.AllocHGlobal((int)hdrSize);
                    var hdr = new WAVEHDR
                    {
                        lpData = pcmPins[i].AddrOfPinnedObject(),
                        dwBufferLength = bytesPerChunk
                    };
                    Marshal.StructureToPtr(hdr, hdrPtrs[i], false);
                    waveOutPrepareHeader(_hWaveOut, hdrPtrs[i], hdrSize);
                }

                while (_mixRunning && !_disposed)
                {
                    var wroteAny = false;
                    for (var b = 0; b < bufferCount; b++)
                    {
                        if (inFlight[b])
                        {
                            var h = (WAVEHDR)Marshal.PtrToStructure(hdrPtrs[b], typeof(WAVEHDR));
                            if ((h.dwFlags & WHDR_DONE) == 0) continue;
                            inFlight[b] = false;
                        }

                        var hasSound = MixChunk(mixFloat);
                        if (!hasSound) continue;

                        var dst = pcmBuffers[b];
                        for (var s = 0; s < samplesPerChunk; s++)
                        {
                            var v = mixFloat[s];
                            if (v > 0.98F) v = 0.98F;
                            else if (v < -0.98F) v = -0.98F;
                            dst[s] = (short)(v * 32767F);
                        }
                        waveOutWrite(_hWaveOut, hdrPtrs[b], hdrSize);
                        inFlight[b] = true;
                        wroteAny = true;
                    }
                    if (!wroteAny) Thread.Sleep(12);
                }
            }
            catch
            {
                // Ignore shutdown race.
            }
            finally
            {
                if (_hWaveOut != IntPtr.Zero)
                {
                    try { waveOutReset(_hWaveOut); } catch { }
                    for (var i = 0; i < bufferCount; i++)
                    {
                        if (hdrPtrs[i] != IntPtr.Zero)
                        {
                            try { waveOutUnprepareHeader(_hWaveOut, hdrPtrs[i], hdrSize); } catch { }
                            Marshal.FreeHGlobal(hdrPtrs[i]);
                        }
                        if (pcmPins[i].IsAllocated) pcmPins[i].Free();
                    }
                    try { waveOutClose(_hWaveOut); } catch { }
                    _hWaveOut = IntPtr.Zero;
                }
            }
        }

        private bool MixChunk(float[] mixFloat)
        {
            lock (_voicesLock)
            {
                if (_voices.Count == 0) return false;
                Array.Clear(mixFloat, 0, mixFloat.Length);
                for (var v = _voices.Count - 1; v >= 0; v--)
                {
                    var voice = _voices[v];
                    var src = voice.Samples;
                    var pos = voice.Position;
                    var avail = src.Length - pos;
                    var count = Math.Min(avail, mixFloat.Length);
                    var g = voice.Gain;
                    for (var i = 0; i < count; i++)
                    {
                        mixFloat[i] += src[pos + i] * g;
                    }
                    voice.Position = pos + count;
                    if (voice.Position >= src.Length)
                        _voices.RemoveAt(v);
                }
                return true;
            }
        }
#endif

        private void PrebakeZoneTones()
        {
            _antennaBuffers[1] = BuildSinglePip(440.0, 0.0, 75, -0.85F);
            _antennaBuffers[2] = BuildSinglePip(554.37, 0.0, 75, 0.85F);
            _antennaBuffers[3] = BuildDoublePip(659.25, 42, 28, -0.85F);
            _antennaBuffers[4] = BuildDoublePip(880.0, 42, 28, 0.85F);
            _antennaBuffers[5] = BuildSinglePip(329.63, 1046.50, 90, 0.0F);
            _antennaBuffers[6] = BuildSinglePip(349.23, 1046.50, 90, 0.0F);
            _antennaBuffers[7] = BuildSinglePip(369.99, 1046.50, 90, 0.0F);
            _antennaBuffers[8] = BuildSinglePip(392.00, 1046.50, 90, 0.0F);
        }

        private static void ComputeSquareRootPan(float pan, out float leftGain, out float rightGain)
        {
            var norm = (Math.Max(-1.0F, Math.Min(1.0F, pan)) + 1.0F) * 0.5F;
            leftGain = (float)Math.Sqrt(1.0F - norm);
            rightGain = (float)Math.Sqrt(norm);
        }

        private static float[] BuildSinglePip(double freqHz, double harmonicHz, int durationMs, float pan)
        {
            var frameCount = Math.Max(1, (SampleRate * durationMs) / 1000);
            var stereo = new float[frameCount * 2];
            float lg, rg;
            ComputeSquareRootPan(pan, out lg, out rg);
            var fadeFrames = Math.Min(frameCount / 4, (SampleRate * 8) / 1000);

            for (var i = 0; i < frameCount; i++)
            {
                var t = i / (double)SampleRate;
                var env = 1.0;
                if (i < fadeFrames) env = 0.5 * (1.0 - Math.Cos(Math.PI * i / fadeFrames));
                else if (i >= frameCount - fadeFrames) env = 0.5 * (1.0 - Math.Cos(Math.PI * (frameCount - 1 - i) / fadeFrames));

                var sample = Math.Sin(2.0 * Math.PI * freqHz * t);
                if (harmonicHz > 0)
                    sample = (sample * 0.55) + (Math.Sin(2.0 * Math.PI * harmonicHz * t) * 0.45);
                var amp = (float)(sample * env * 0.35);
                stereo[i * 2] = amp * lg;
                stereo[i * 2 + 1] = amp * rg;
            }
            return stereo;
        }

        private static float[] BuildDoublePip(double freqHz, int pipMs, int gapMs, float pan)
        {
            var pip = BuildSinglePip(freqHz, 0.0, pipMs, pan);
            var gapSamples = ((SampleRate * gapMs) / 1000) * 2;
            var total = new float[(pip.Length * 2) + gapSamples];
            Array.Copy(pip, 0, total, 0, pip.Length);
            Array.Copy(pip, 0, total, pip.Length + gapSamples, pip.Length);
            return total;
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            lock (_initLock)
            {
#if USE_NAUDIO
                try { _outputDevice?.Stop(); } catch { }
                try { _outputDevice?.Dispose(); } catch { }
                _outputDevice = null;
                _mixer = null;
#else
                _mixRunning = false;
                if (_mixThread != null)
                {
                    try { _mixThread.Join(500); } catch { }
                    _mixThread = null;
                }
#endif
            }
        }
    }
}
