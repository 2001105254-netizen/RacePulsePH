using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace RacePulseRfidBridge
{
    [StructLayout(LayoutKind.Explicit, Size = 192)]
    internal struct SpscPaddedIndices
    {
        // Cache line 0 (bytes 0..63): Producer-owned write cursor + producer shadow of read cursor
        [FieldOffset(0)] public long WriteIndex;
        [FieldOffset(8)] public long CachedReadIndex;

        // Cache line 1 (bytes 64..127): Consumer-owned read cursor + consumer shadow of write cursor
        [FieldOffset(64)] public long ReadIndex;
        [FieldOffset(72)] public long CachedWriteIndex;

        // Cache line 2 (bytes 128..191): Seal flag for safe elastic handoff
        [FieldOffset(128)] public int Sealed;
    }

    /// <summary>
    /// Cache-line padded SPSC ring segment (MCRingBuffer / Bounded FIFO Queue design).
    /// Separates producer writeIndex, consumer readIndex, and cached shadow indices onto
    /// distinct 64-byte CPU cache lines to prevent MESI false sharing across cores.
    /// </summary>
    internal sealed class SpscRingSegment<T> where T : struct
    {
        private readonly T[] _buffer;
        private readonly int _mask;
        private SpscPaddedIndices _idx;
        internal SpscRingSegment<T> Next;

        public SpscRingSegment(int capacity)
        {
            var pow2 = NextPowerOfTwo(Math.Max(16, capacity));
            _buffer = new T[pow2];
            _mask = pow2 - 1;
        }

        public int Capacity { get { return _buffer.Length; } }

        public int ApproximateCount
        {
            get
            {
                var w = Volatile.Read(ref _idx.WriteIndex);
                var r = Volatile.Read(ref _idx.ReadIndex);
                var diff = w - r;
                if (diff < 0) return 0;
                return diff > _buffer.Length ? _buffer.Length : (int)diff;
            }
        }

        public bool IsSealed { get { return Volatile.Read(ref _idx.Sealed) != 0; } }

        public void Seal(SpscRingSegment<T> nextSegment)
        {
            Volatile.Write(ref Next, nextSegment);
            Volatile.Write(ref _idx.Sealed, 1);
        }

        public bool TryEnqueue(ref T item)
        {
            var write = _idx.WriteIndex;
            var cap = _buffer.Length;
            if (write - _idx.CachedReadIndex >= cap)
            {
                _idx.CachedReadIndex = Volatile.Read(ref _idx.ReadIndex);
                if (write - _idx.CachedReadIndex >= cap)
                    return false;
            }

            _buffer[(int)(write & _mask)] = item;
            Volatile.Write(ref _idx.WriteIndex, write + 1);
            return true;
        }

        public bool TryDequeue(out T item)
        {
            var read = _idx.ReadIndex;
            if (read == _idx.CachedWriteIndex)
            {
                _idx.CachedWriteIndex = Volatile.Read(ref _idx.WriteIndex);
                if (read == _idx.CachedWriteIndex)
                {
                    item = default(T);
                    return false;
                }
            }

            var slot = (int)(read & _mask);
            item = _buffer[slot];
            _buffer[slot] = default(T);
            Volatile.Write(ref _idx.ReadIndex, read + 1);
            return true;
        }

        internal static int NextPowerOfTwo(int value)
        {
            if (value <= 16) return 16;
            var v = value - 1;
            v |= v >> 1;
            v |= v >> 2;
            v |= v >> 4;
            v |= v >> 8;
            v |= v >> 16;
            return v + 1;
        }
    }

    /// <summary>
    /// Elastic lock-free Single-Producer Single-Consumer ring queue (EQueue principle).
    /// Supports zero-drop online capacity expansion (e.g. 4,096 -> 65,536 -> 131,072) while
    /// maintaining strict FIFO ordering because the consumer fully drains the sealed segment
    /// before advancing to the expanded segment.
    /// </summary>
    public sealed class ElasticSpscRing<T> where T : struct
    {
        private SpscRingSegment<T> _producerSegment;
        private SpscRingSegment<T> _consumerSegment;
        private readonly object _resizeLock = new object();
        private long _droppedCount;

        public ElasticSpscRing(int initialCapacity = 4096)
        {
            var seg = new SpscRingSegment<T>(initialCapacity);
            _producerSegment = seg;
            _consumerSegment = seg;
        }

        public int Capacity
        {
            get { return Volatile.Read(ref _producerSegment).Capacity; }
        }

        public long DroppedCount
        {
            get { return Interlocked.Read(ref _droppedCount); }
        }

        public int Occupancy
        {
            get
            {
                var prod = Volatile.Read(ref _producerSegment);
                var cons = Volatile.Read(ref _consumerSegment);
                if (ReferenceEquals(prod, cons))
                    return prod.ApproximateCount;
                return prod.ApproximateCount + cons.ApproximateCount;
            }
        }

        public double FillRatio
        {
            get
            {
                var cap = Capacity;
                if (cap <= 0) return 0.0;
                var occ = Occupancy;
                return occ >= cap ? 1.0 : (double)occ / cap;
            }
        }

        /// <summary>
        /// Safely switches producer to a larger pre-allocated ring segment without losing
        /// or reordering any in-flight items. Can be invoked from producer or control thread.
        /// </summary>
        public bool TryExpandCapacity(int targetCapacity)
        {
            var normalized = SpscRingSegment<T>.NextPowerOfTwo(Math.Max(16, targetCapacity));
            var current = Volatile.Read(ref _producerSegment);
            if (current.Capacity >= normalized)
                return false;

            lock (_resizeLock)
            {
                current = _producerSegment;
                if (current.Capacity >= normalized)
                    return false;

                var next = new SpscRingSegment<T>(normalized);
                current.Seal(next);
                Volatile.Write(ref _producerSegment, next);
                return true;
            }
        }

        /// <summary>
        /// Optionally steps down capacity only when the ring is completely idle/empty (e.g. Standby).
        /// </summary>
        public bool TryShrinkWhenIdle(int targetCapacity)
        {
            var normalized = SpscRingSegment<T>.NextPowerOfTwo(Math.Max(16, targetCapacity));
            var current = Volatile.Read(ref _producerSegment);
            if (current.Capacity <= normalized || Occupancy > 0)
                return false;

            lock (_resizeLock)
            {
                current = _producerSegment;
                if (current.Capacity <= normalized || Occupancy > 0)
                    return false;

                var next = new SpscRingSegment<T>(normalized);
                current.Seal(next);
                Volatile.Write(ref _producerSegment, next);
                return true;
            }
        }

        public bool TryEnqueue(ref T item)
        {
            var seg = Volatile.Read(ref _producerSegment);
            if (seg.TryEnqueue(ref item))
                return true;

            Interlocked.Increment(ref _droppedCount);
            return false;
        }

        public bool TryDequeue(out T item)
        {
            while (true)
            {
                var seg = _consumerSegment;
                if (seg.TryDequeue(out item))
                    return true;

                if (seg.IsSealed)
                {
                    var next = Volatile.Read(ref seg.Next);
                    if (next != null)
                    {
                        // Re-check once after seeing Seal to avoid missing a final write before seal took effect.
                        if (seg.TryDequeue(out item))
                            return true;
                        Volatile.Write(ref _consumerSegment, next);
                        continue;
                    }
                }
                item = default(T);
                return false;
            }
        }

        public int DrainBatch(T[] destination, int maxCount)
        {
            if (destination == null || maxCount <= 0) return 0;
            var limit = Math.Min(destination.Length, maxCount);
            var count = 0;
            while (count < limit)
            {
                T item;
                if (!TryDequeue(out item)) break;
                destination[count++] = item;
            }
            return count;
        }
    }

    /// <summary>
    /// 3-stage hybrid wait signal (SpinWait -> Yield -> kernel ManualResetEventSlim).
    /// Eliminates kernel SetEvent syscalls on every tag read during active bursts while
    /// preserving sub-millisecond wake when the consumer parks.
    /// </summary>
    public sealed class HybridSignal : IDisposable
    {
        private readonly ManualResetEventSlim _event = new ManualResetEventSlim(false);
        private int _consumerParked;

        public void NotifyIfParked()
        {
            if (Volatile.Read(ref _consumerParked) == 1)
            {
                _event.Set();
            }
        }

        public void ForceNotify()
        {
            _event.Set();
        }

        public bool Wait(int timeoutMs, CancellationToken token)
        {
            var spin = new SpinWait();
            for (var i = 0; i < 16; i++)
            {
                if (token.IsCancellationRequested) return false;
                if (_event.IsSet)
                {
                    _event.Reset();
                    return true;
                }
                spin.SpinOnce();
            }

            _event.Reset();
            Volatile.Write(ref _consumerParked, 1);
            try
            {
                return _event.Wait(timeoutMs, token);
            }
            catch (OperationCanceledException)
            {
                return false;
            }
            finally
            {
                Volatile.Write(ref _consumerParked, 0);
            }
        }

        public void Dispose()
        {
            _event.Dispose();
        }
    }
}
