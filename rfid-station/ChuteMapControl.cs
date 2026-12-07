using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace RacePulseTimingStation
{
    internal sealed class AntennaZoneSnapshot
    {
        public int Antenna;
        public bool Enabled;
        public int ScanCount;
        public int LastRssi;
        public int PowerDbm;
        public long LastHitTicks;
    }

    /// <summary>
    /// Interactive top-down physical chute map grouping ANT1-ANT8 into:
    /// Before the Line (-0.75m L/R), Finish Blue Mats (0.00m Mat 1-4), and After the Line (+0.75m L/R).
    /// Plain-language status by default; technical dBm & ANT# cleanly on hover tooltip.
    /// </summary>
    internal sealed class ChuteMapControl : Control
    {
        private readonly AntennaZoneSnapshot[] _zones = new AntennaZoneSnapshot[9];
        private readonly Rectangle[] _tileBounds = new Rectangle[9];
        private readonly ToolTip _tip = new ToolTip();
        private int _hoveredAntenna;

        public ChuteMapControl()
        {
            DoubleBuffered = true;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.ResizeRedraw | ControlStyles.UserPaint, true);
            BackColor = StationTheme.CardBg;
            MinimumSize = new Size(560, 180);
            Height = 196;
            for (var i = 1; i <= 8; i++)
            {
                _zones[i] = new AntennaZoneSnapshot { Antenna = i, Enabled = i <= 4 };
            }
        }

        public void UpdateSnapshot(int[] activeAntennas, int[] powersDbm, int[] scanCounts, int[] lastRssi, long[] lastHitTicks)
        {
            var activeSet = new HashSet<int>(activeAntennas ?? new int[0]);
            for (var ant = 1; ant <= 8; ant++)
            {
                var z = _zones[ant];
                z.Enabled = activeSet.Contains(ant);
                z.PowerDbm = (powersDbm != null && ant <= powersDbm.Length) ? powersDbm[ant - 1] : 0;
                z.ScanCount = (scanCounts != null && ant < scanCounts.Length) ? scanCounts[ant] : 0;
                z.LastRssi = (lastRssi != null && ant < lastRssi.Length) ? lastRssi[ant] : 0;
                z.LastHitTicks = (lastHitTicks != null && ant < lastHitTicks.Length) ? lastHitTicks[ant] : 0;
            }
            Invalidate();
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            var hit = 0;
            for (var ant = 1; ant <= 8; ant++)
            {
                if (_tileBounds[ant].Contains(e.Location))
                {
                    hit = ant;
                    break;
                }
            }
            if (hit != _hoveredAntenna)
            {
                _hoveredAntenna = hit;
                if (hit > 0)
                {
                    var z = _zones[hit];
                    var pwr = z.PowerDbm > 0 ? (z.PowerDbm + " dBm TX") : "TX default";
                    var rssi = z.LastRssi < 0 ? (z.LastRssi + " dBm peak") : "No recent read";
                    _tip.SetToolTip(this, "ANT" + hit + " · " + pwr + " · " + rssi + " · " + z.ScanCount + " scans");
                }
                else
                {
                    _tip.SetToolTip(this, string.Empty);
                }
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(StationTheme.CardBg);

            var w = Math.Max(300, Width);
            var h = Math.Max(140, Height);
            var pad = 8;
            var gap = 12;
            var zoneHeaderH = 22;
            var contentTop = pad + zoneHeaderH;
            var contentH = h - contentTop - pad;

            var sideColW = (int)(w * 0.25);
            var matColW = w - (sideColW * 2) - (gap * 2) - (pad * 2);

            var preRect = new Rectangle(pad, contentTop, sideColW, contentH);
            var matRect = new Rectangle(preRect.Right + gap, contentTop, Math.Max(120, matColW), contentH);
            var postRect = new Rectangle(matRect.Right + gap, contentTop, sideColW, contentH);

            DrawZoneHeader(g, "BEFORE THE LINE (-0.75m)", preRect.X, pad, preRect.Width, StationTheme.TextSecondary);
            DrawZoneHeader(g, "FINISH LINE BLUE MATS (0.00m)", matRect.X, pad, matRect.Width, StationTheme.TestBlueText);
            DrawZoneHeader(g, "AFTER THE LINE (+0.75m)", postRect.X, pad, postRect.Width, StationTheme.TextSecondary);

            var nowTicks = Stopwatch.GetTimestamp();

            // Pre-line: ANT1 (Left top), ANT2 (Right bottom)
            var halfH = (contentH - 8) / 2;
            _tileBounds[1] = new Rectangle(preRect.X, preRect.Y, preRect.Width, halfH);
            _tileBounds[2] = new Rectangle(preRect.X, preRect.Y + halfH + 8, preRect.Width, contentH - halfH - 8);
            DrawTile(g, _tileBounds[1], _zones[1], "Left Beam", false, nowTicks);
            DrawTile(g, _tileBounds[2], _zones[2], "Right Beam", false, nowTicks);

            // Finish mats: ANT5..ANT8 side-by-side royal-blue mat lanes
            var matGap = 6;
            var laneW = (matRect.Width - (matGap * 3)) / 4;
            for (var i = 0; i < 4; i++)
            {
                var ant = 5 + i;
                var rx = matRect.X + i * (laneW + matGap);
                _tileBounds[ant] = new Rectangle(rx, matRect.Y, laneW, contentH);
                DrawTile(g, _tileBounds[ant], _zones[ant], "Mat " + (i + 1), true, nowTicks);
            }

            // Post-line: ANT3 (Left top), ANT4 (Right bottom)
            _tileBounds[3] = new Rectangle(postRect.X, postRect.Y, postRect.Width, halfH);
            _tileBounds[4] = new Rectangle(postRect.X, postRect.Y + halfH + 8, postRect.Width, contentH - halfH - 8);
            DrawTile(g, _tileBounds[3], _zones[3], "Left Beam", false, nowTicks);
            DrawTile(g, _tileBounds[4], _zones[4], "Right Beam", false, nowTicks);
        }

        private static void DrawZoneHeader(Graphics g, string title, int x, int y, int width, Color color)
        {
            using (var brush = new SolidBrush(color))
            {
                var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
                g.DrawString(title, StationTheme.FontCaptionBold, brush, new RectangleF(x, y, width, 18), fmt);
            }
        }

        private static void DrawTile(Graphics g, Rectangle rect, AntennaZoneSnapshot z, string title, bool isMat, long nowTicks)
        {
            var secondsAgo = z.LastHitTicks > 0 ? (nowTicks - z.LastHitTicks) / (double)Stopwatch.Frequency : 9999.0;
            var isPulsing = z.Enabled && secondsAgo < 2.2;

            Color bg, border, dotColor, subColor;
            string statusLine;

            if (!z.Enabled)
            {
                bg = StationTheme.CardInsetBg;
                border = StationTheme.SubtleBorder;
                dotColor = StationTheme.StandbySlate;
                subColor = StationTheme.TextMuted;
                statusLine = "Off";
            }
            else if (isPulsing)
            {
                bg = isMat ? Color.FromArgb(24, 62, 130) : StationTheme.ReadyGreenBg;
                border = isMat ? Color.FromArgb(96, 165, 250) : StationTheme.ReadyGreen;
                dotColor = isMat ? Color.FromArgb(147, 197, 253) : StationTheme.ReadyGreen;
                subColor = StationTheme.TextPrimary;
                statusLine = "Reading now";
            }
            else
            {
                bg = isMat ? Color.FromArgb(20, 38, 72) : StationTheme.CardInsetBg;
                border = isMat ? Color.FromArgb(46, 86, 158) : StationTheme.CardBorder;
                dotColor = z.ScanCount > 0 ? StationTheme.ReadyGreen : StationTheme.StandbySlate;
                subColor = StationTheme.TextSecondary;
                statusLine = z.ScanCount > 0 ? (secondsAgo < 60 ? ((int)secondsAgo + "s ago") : "Ready") : "Ready";
            }

            using (var path = StationTheme.CreateRoundedRectPath(rect, 8))
            using (var fill = new SolidBrush(bg))
            using (var pen = new Pen(border, isPulsing ? 1.75F : 1F))
            {
                g.FillPath(fill, path);
                g.DrawPath(pen, path);
            }

            // Status dot + title
            using (var dotBrush = new SolidBrush(dotColor))
            {
                g.FillEllipse(dotBrush, rect.X + 10, rect.Y + 12, 8, 8);
            }
            using (var titleBrush = new SolidBrush(z.Enabled ? StationTheme.TextPrimary : StationTheme.TextMuted))
            using (var subBrush = new SolidBrush(subColor))
            {
                g.DrawString(title, StationTheme.FontBodyBold, titleBrush, rect.X + 22, rect.Y + 8);
                if (isMat)
                {
                    g.DrawString(statusLine, StationTheme.FontCaption, subBrush, rect.X + 10, rect.Y + 38);
                    g.DrawString(z.ScanCount.ToString("N0") + " reads", StationTheme.FontCaptionBold, titleBrush, rect.X + 10, rect.Y + 62);
                    if (z.LastRssi < 0)
                        g.DrawString(z.LastRssi + " dBm", StationTheme.FontCaption, subBrush, rect.X + 10, rect.Y + 84);
                }
                else
                {
                    g.DrawString(statusLine + " · " + z.ScanCount.ToString("N0") + " reads", StationTheme.FontCaption, subBrush, rect.X + 10, rect.Y + 32);
                }
            }
        }
    }
}
