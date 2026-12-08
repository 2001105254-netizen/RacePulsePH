using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace RacePulseRfidBridge
{
    /// <summary>
    /// Zero-reflection JSON serializer for BridgeEvent wire batches and NDJSON spool lines.
    /// Replaces reflection-heavy JavaScriptSerializer on hot paths to cut Gen0/Gen1 GC churn.
    /// </summary>
    public static class BridgeJsonWriter
    {
        [ThreadStatic]
        private static StringBuilder _threadSb;

        private static StringBuilder BorrowBuilder(int initialCapacity)
        {
            var sb = _threadSb;
            if (sb == null)
            {
                sb = new StringBuilder(Math.Max(4096, initialCapacity));
                _threadSb = sb;
            }
            else
            {
                sb.Clear();
                if (sb.Capacity < initialCapacity && initialCapacity <= 512 * 1024)
                    sb.EnsureCapacity(initialCapacity);
            }
            return sb;
        }

        public static string SerializeWireSingle(BridgeEvent ev)
        {
            var sb = BorrowBuilder(384);
            AppendWireEvent(sb, ev);
            return sb.ToString();
        }

        public static string SerializeWireBatch(IList<BridgeEvent> events)
        {
            if (events == null || events.Count == 0) return "{\"events\":[]}";
            var sb = BorrowBuilder(events.Count * 280 + 32);
            sb.Append("{\"events\":[");
            for (var i = 0; i < events.Count; i++)
            {
                if (i > 0) sb.Append(',');
                AppendWireEvent(sb, events[i]);
            }
            sb.Append("]}");
            return sb.ToString();
        }

        public static string SerializeSpoolLine(BridgeEvent ev)
        {
            var sb = BorrowBuilder(384);
            AppendSpoolEvent(sb, ev);
            return sb.ToString();
        }

        public static void AppendSpoolLine(StringBuilder sb, BridgeEvent ev)
        {
            AppendSpoolEvent(sb, ev);
            sb.AppendLine();
        }

        public static string SerializeTestChipEvent(TestChipReadEventArgs ev)
        {
            var sb = BorrowBuilder(256);
            sb.Append("{\"epc\":");
            AppendJsonString(sb, ev.Epc);
            sb.Append(",\"antenna\":");
            sb.Append(ev.Antenna.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"zone\":");
            AppendJsonString(sb, ev.Zone.ToString());
            sb.Append(",\"rssi\":");
            sb.Append(ev.Rssi.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"phase\":");
            sb.Append(ev.Phase.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"frequency\":");
            sb.Append(ev.Frequency.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"isTestChip\":true,\"isLockedTestChip\":");
            sb.Append(ev.IsLockedTestChip ? "true" : "false");
            sb.Append(",\"timestamp\":");
            AppendJsonString(sb, DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture));
            sb.Append('}');
            return sb.ToString();
        }

        private static void AppendWireEvent(StringBuilder sb, BridgeEvent ev)
        {
            sb.Append("{\"id\":");
            AppendJsonString(sb, ev.Id);
            sb.Append(",\"epc\":");
            AppendJsonString(sb, ev.Epc);
            sb.Append(",\"antenna\":");
            sb.Append(ev.Antenna.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"timestamp\":");
            AppendJsonString(sb, ev.Timestamp);
            sb.Append(",\"readerSequence\":");
            sb.Append(ev.ReaderSequence.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"monotonicTicks\":");
            AppendJsonString(sb, ev.MonotonicTicks);
            sb.Append(",\"monotonicFrequency\":");
            AppendJsonString(sb, ev.MonotonicFrequency);
            sb.Append(",\"clockSource\":");
            AppendJsonString(sb, ev.ClockSource);

            if (ev.PeakRssi != 0)
            {
                sb.Append(",\"peakRssi\":");
                sb.Append(ev.PeakRssi.ToString(CultureInfo.InvariantCulture));
            }
            if (ev.HitCount > 0)
            {
                sb.Append(",\"hitCount\":");
                sb.Append(ev.HitCount.ToString(CultureInfo.InvariantCulture));
            }
            if (ev.EntryAntenna > 0)
            {
                sb.Append(",\"entryAntenna\":");
                sb.Append(ev.EntryAntenna.ToString(CultureInfo.InvariantCulture));
            }
            if (ev.PeakAntenna > 0)
            {
                sb.Append(",\"peakAntenna\":");
                sb.Append(ev.PeakAntenna.ToString(CultureInfo.InvariantCulture));
            }
            if (ev.ExitAntenna > 0)
            {
                sb.Append(",\"exitAntenna\":");
                sb.Append(ev.ExitAntenna.ToString(CultureInfo.InvariantCulture));
            }
            if (!string.IsNullOrEmpty(ev.CrossingMethod))
            {
                sb.Append(",\"crossingMethod\":");
                AppendJsonString(sb, ev.CrossingMethod);
            }
            if (ev.FirstSeenDeltaMs > 0)
            {
                sb.Append(",\"firstSeenDeltaMs\":");
                sb.Append(ev.FirstSeenDeltaMs.ToString(CultureInfo.InvariantCulture));
            }
            if (!string.IsNullOrEmpty(ev.ReaderId))
            {
                sb.Append(",\"readerId\":");
                AppendJsonString(sb, ev.ReaderId);
            }
            sb.Append('}');
        }

        private static void AppendSpoolEvent(StringBuilder sb, BridgeEvent ev)
        {
            sb.Append("{\"Id\":");
            AppendJsonString(sb, ev.Id);
            sb.Append(",\"Epc\":");
            AppendJsonString(sb, ev.Epc);
            sb.Append(",\"Antenna\":");
            sb.Append(ev.Antenna.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"Timestamp\":");
            AppendJsonString(sb, ev.Timestamp);
            sb.Append(",\"ReaderSequence\":");
            sb.Append(ev.ReaderSequence.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"MonotonicTicks\":");
            AppendJsonString(sb, ev.MonotonicTicks);
            sb.Append(",\"MonotonicFrequency\":");
            AppendJsonString(sb, ev.MonotonicFrequency);
            sb.Append(",\"ClockSource\":");
            AppendJsonString(sb, ev.ClockSource);

            if (ev.PeakRssi != 0)
            {
                sb.Append(",\"PeakRssi\":");
                sb.Append(ev.PeakRssi.ToString(CultureInfo.InvariantCulture));
            }
            if (ev.HitCount > 0)
            {
                sb.Append(",\"HitCount\":");
                sb.Append(ev.HitCount.ToString(CultureInfo.InvariantCulture));
            }
            if (ev.EntryAntenna > 0)
            {
                sb.Append(",\"EntryAntenna\":");
                sb.Append(ev.EntryAntenna.ToString(CultureInfo.InvariantCulture));
            }
            if (ev.PeakAntenna > 0)
            {
                sb.Append(",\"PeakAntenna\":");
                sb.Append(ev.PeakAntenna.ToString(CultureInfo.InvariantCulture));
            }
            if (ev.ExitAntenna > 0)
            {
                sb.Append(",\"ExitAntenna\":");
                sb.Append(ev.ExitAntenna.ToString(CultureInfo.InvariantCulture));
            }
            if (!string.IsNullOrEmpty(ev.CrossingMethod))
            {
                sb.Append(",\"CrossingMethod\":");
                AppendJsonString(sb, ev.CrossingMethod);
            }
            if (ev.FirstSeenDeltaMs > 0)
            {
                sb.Append(",\"FirstSeenDeltaMs\":");
                sb.Append(ev.FirstSeenDeltaMs.ToString(CultureInfo.InvariantCulture));
            }
            if (!string.IsNullOrEmpty(ev.ReaderId))
            {
                sb.Append(",\"ReaderId\":");
                AppendJsonString(sb, ev.ReaderId);
            }
            sb.Append('}');
        }

        public static void AppendJsonString(StringBuilder sb, string value)
        {
            if (value == null)
            {
                sb.Append("null");
                return;
            }
            sb.Append('"');
            for (var i = 0; i < value.Length; i++)
            {
                var c = value[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.Append("\\u");
                            sb.Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
        }
    }
}
