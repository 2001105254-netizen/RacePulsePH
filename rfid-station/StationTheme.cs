using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace RacePulseTimingStation
{
    /// <summary>
    /// Shared visual design tokens for RacePulseTimingStation.exe matching .impeccable.md:
    /// Charcoal header, restrained dark slate cards, RacePulse system red reserved for
    /// brand & Live Race state, crisp traffic-light status badges, 4 type sizes, 2 weights.
    /// </summary>
    internal static class StationTheme
    {
        // Surfaces (60 / 30 / 10 split)
        public static readonly Color CanvasBg = Color.FromArgb(15, 17, 22);
        public static readonly Color HeaderBg = Color.FromArgb(20, 22, 29);
        public static readonly Color NavRailBg = Color.FromArgb(18, 20, 27);
        public static readonly Color CardBg = Color.FromArgb(25, 28, 37);
        public static readonly Color CardInsetBg = Color.FromArgb(19, 22, 30);
        public static readonly Color CardBorder = Color.FromArgb(44, 49, 64);
        public static readonly Color SubtleBorder = Color.FromArgb(34, 38, 50);

        // Text (WCAG AA+ on dark surfaces)
        public static readonly Color TextPrimary = Color.FromArgb(244, 246, 250);
        public static readonly Color TextSecondary = Color.FromArgb(164, 172, 190);
        public static readonly Color TextMuted = Color.FromArgb(124, 132, 152);

        // Semantic Accents & Mode Colors
        public static readonly Color BrandRed = Color.FromArgb(220, 38, 38);
        public static readonly Color BrandRedDark = Color.FromArgb(153, 27, 27);
        public static readonly Color BrandRedSoft = Color.FromArgb(62, 22, 26);

        public static readonly Color ReadyGreen = Color.FromArgb(34, 197, 94);
        public static readonly Color ReadyGreenBg = Color.FromArgb(18, 54, 36);
        public static readonly Color ReadyGreenText = Color.FromArgb(134, 239, 172);

        public static readonly Color WarnAmber = Color.FromArgb(245, 158, 11);
        public static readonly Color WarnAmberBg = Color.FromArgb(68, 44, 12);
        public static readonly Color WarnAmberText = Color.FromArgb(253, 224, 130);

        public static readonly Color ErrorRed = Color.FromArgb(239, 68, 68);
        public static readonly Color ErrorRedBg = Color.FromArgb(68, 24, 28);
        public static readonly Color ErrorRedText = Color.FromArgb(252, 165, 165);

        public static readonly Color TestBlue = Color.FromArgb(37, 99, 235);
        public static readonly Color TestBlueBg = Color.FromArgb(22, 46, 88);
        public static readonly Color TestBlueText = Color.FromArgb(147, 197, 253);

        public static readonly Color StandbySlate = Color.FromArgb(71, 85, 105);
        public static readonly Color StandbySlateBg = Color.FromArgb(36, 41, 54);
        public static readonly Color StandbySlateText = Color.FromArgb(203, 213, 225);

        public static readonly Color NeutralBtn = Color.FromArgb(46, 52, 68);
        public static readonly Color PrimaryBtn = Color.FromArgb(220, 38, 38);

        // 4 Font Sizes, 2 Weights (Bold / Regular)
        public static readonly Font FontDisplay = new Font("Segoe UI", 17F, FontStyle.Bold);
        public static readonly Font FontHeading = new Font("Segoe UI", 11.5F, FontStyle.Bold);
        public static readonly Font FontBodyBold = new Font("Segoe UI", 9.5F, FontStyle.Bold);
        public static readonly Font FontBody = new Font("Segoe UI", 9.5F, FontStyle.Regular);
        public static readonly Font FontCaptionBold = new Font("Segoe UI", 8.25F, FontStyle.Bold);
        public static readonly Font FontCaption = new Font("Segoe UI", 8.25F, FontStyle.Regular);
        public static readonly Font FontMono = new Font("Consolas", 9F, FontStyle.Regular);

        public static Button CreateButton(string text, Color backColor, Color? foreColor = null, int height = 34)
        {
            var btn = new Button
            {
                Text = text,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                MinimumSize = new Size(88, height),
                Height = height,
                Padding = new Padding(12, 0, 12, 0),
                FlatStyle = FlatStyle.Flat,
                BackColor = backColor,
                ForeColor = foreColor ?? TextPrimary,
                Font = FontBodyBold,
                UseMnemonic = false,
                Cursor = Cursors.Hand,
                Margin = new Padding(0, 0, 8, 6)
            };
            btn.FlatAppearance.BorderSize = 1;
            btn.FlatAppearance.BorderColor = Color.FromArgb(
                Math.Min(255, backColor.R + 24),
                Math.Min(255, backColor.G + 24),
                Math.Min(255, backColor.B + 24));
            btn.FlatAppearance.MouseOverBackColor = Color.FromArgb(
                Math.Min(255, backColor.R + 14),
                Math.Min(255, backColor.G + 14),
                Math.Min(255, backColor.B + 14));
            return btn;
        }

        public static Label CreateHeading(string text)
        {
            return new Label
            {
                Text = text,
                AutoSize = true,
                Font = FontHeading,
                ForeColor = TextPrimary,
                UseMnemonic = false,
                Margin = new Padding(0, 0, 0, 6)
            };
        }

        public static Label CreateCaption(string text, Color? color = null)
        {
            return new Label
            {
                Text = text,
                AutoSize = true,
                Font = FontCaption,
                ForeColor = color ?? TextSecondary,
                UseMnemonic = false,
                Margin = new Padding(0, 0, 0, 4)
            };
        }

        public static void ConfigureDarkListView(ListView lv)
        {
            lv.OwnerDraw = true;
            lv.BackColor = CardInsetBg;
            lv.ForeColor = TextPrimary;
            lv.BorderStyle = BorderStyle.None;
            lv.FullRowSelect = true;

            Action stretchLastColumn = () =>
            {
                if (lv.Columns.Count == 0 || lv.ClientSize.Width <= 0) return;
                var fixedWidth = 0;
                for (var i = 0; i < lv.Columns.Count - 1; i++)
                {
                    fixedWidth += lv.Columns[i].Width;
                }
                var remaining = Math.Max(80, lv.ClientSize.Width - fixedWidth - 4);
                var last = lv.Columns[lv.Columns.Count - 1];
                if (Math.Abs(last.Width - remaining) > 2)
                {
                    last.Width = remaining;
                }
            };
            lv.HandleCreated += (s, e) => lv.BeginInvoke(stretchLastColumn);
            lv.Resize += (s, e) => stretchLastColumn();

            lv.DrawColumnHeader += (s, e) =>
            {
                using (var bg = new SolidBrush(Color.FromArgb(22, 25, 34)))
                using (var border = new Pen(CardBorder))
                using (var textBr = new SolidBrush(TextSecondary))
                {
                    e.Graphics.FillRectangle(bg, e.Bounds);
                    e.Graphics.DrawLine(border, e.Bounds.Left, e.Bounds.Bottom - 1, e.Bounds.Right, e.Bounds.Bottom - 1);
                    var textRect = new Rectangle(e.Bounds.X + 8, e.Bounds.Y, Math.Max(0, e.Bounds.Width - 12), e.Bounds.Height);
                    TextRenderer.DrawText(e.Graphics, e.Header.Text, FontCaptionBold, textRect, TextSecondary, TextFormatFlags.VerticalCenter | TextFormatFlags.Left | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
                }
            };
            lv.DrawItem += (s, e) => { /* Drawn in DrawSubItem */ };
            lv.DrawSubItem += (s, e) =>
            {
                var selected = (e.ItemState & ListViewItemStates.Selected) != 0;
                var rowBg = selected ? Color.FromArgb(34, 42, 62) : (e.ItemIndex % 2 == 0 ? CardInsetBg : Color.FromArgb(22, 25, 33));
                using (var bg = new SolidBrush(rowBg))
                {
                    e.Graphics.FillRectangle(bg, e.Bounds);
                }
                var textRect = new Rectangle(e.Bounds.X + 8, e.Bounds.Y, Math.Max(0, e.Bounds.Width - 12), e.Bounds.Height);
                TextRenderer.DrawText(e.Graphics, e.SubItem.Text, FontBody, textRect, TextPrimary, TextFormatFlags.VerticalCenter | TextFormatFlags.Left | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
            };
        }

        public static GraphicsPath CreateRoundedRectPath(Rectangle bounds, int radius)
        {
            var path = new GraphicsPath();
            var d = radius * 2;
            if (d > bounds.Width) d = bounds.Width;
            if (d > bounds.Height) d = bounds.Height;
            if (d <= 0)
            {
                path.AddRectangle(bounds);
                return path;
            }
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    internal class BufferedPanel : Panel
    {
        public BufferedPanel()
        {
            DoubleBuffered = true;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.ResizeRedraw, true);
        }
    }

    internal sealed class RoundedCardPanel : BufferedPanel
    {
        public int CornerRadius { get; set; } = 10;
        public Color BorderColor { get; set; } = StationTheme.CardBorder;
        public Color FillColor { get; set; } = StationTheme.CardBg;

        public RoundedCardPanel()
        {
            BackColor = Color.Transparent;
            Padding = new Padding(16);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            var rect = new Rectangle(0, 0, Math.Max(1, Width - 1), Math.Max(1, Height - 1));
            using (var path = StationTheme.CreateRoundedRectPath(rect, CornerRadius))
            using (var brush = new SolidBrush(FillColor))
            using (var pen = new Pen(BorderColor, 1F))
            {
                e.Graphics.FillPath(brush, path);
                e.Graphics.DrawPath(pen, path);
            }
        }
    }
}
