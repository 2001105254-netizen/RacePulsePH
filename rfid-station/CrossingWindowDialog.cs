using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
using RacePulseRfidBridge;

namespace RacePulseTimingStation
{
    /// <summary>
    /// Live Crossing Window Inspector dialog opened from the top-bar "Crossing Window" button.
    /// Allows operators to toggle the 300ms Peak/Mat Crossing Window on/off, adjust window ms,
    /// and visually verify how multi-antenna raw hits collapse into one exact crossing timestamp.
    /// </summary>
    internal sealed class CrossingWindowDialog : Form
    {
        private readonly RfidBridgeService _bridge;
        private readonly Action<bool, int> _onSettingsChanged;
        private readonly CheckBox _enableToggle = new CheckBox();
        private readonly NumericUpDown _windowMsInput = new NumericUpDown();
        private readonly Label _statusBadge = new Label();
        private readonly ListView _list = new ListView();
        private readonly Panel _timelinePanel = new BufferedPanel();
        private readonly System.Windows.Forms.Timer _refreshTimer = new System.Windows.Forms.Timer();
        private CrossingDecisionRecord[] _records = new CrossingDecisionRecord[0];
        private CrossingDecisionRecord _selected;

        public CrossingWindowDialog(RfidBridgeService bridge, bool enabled, int windowMs, Action<bool, int> onSettingsChanged)
        {
            _bridge = bridge;
            _onSettingsChanged = onSettingsChanged;

            Text = "Crossing Window (Finish Accuracy)";
            Size = new Size(880, 580);
            MinimumSize = new Size(780, 500);
            StartPosition = FormStartPosition.CenterParent;
            BackColor = StationTheme.CanvasBg;
            ForeColor = StationTheme.TextPrimary;
            Font = StationTheme.FontBody;

            BuildUi(enabled, windowMs);
            _refreshTimer.Interval = 250;
            _refreshTimer.Tick += (s, e) => RefreshRecords();
            _refreshTimer.Start();
            RefreshRecords();
        }

        private void BuildUi(bool enabled, int windowMs)
        {
            var root = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(16),
                ColumnCount = 1,
                RowCount = 4
            };
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 58));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 132));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            Controls.Add(root);

            // Control card
            var topCard = new RoundedCardPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 0, 0, 12) };
            var topFlow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true };
            var desc = new Label
            {
                Text = "Buffers rapid reads over a short window and chooses the Finish Mat center peak (or Before/After midpoint) instead of early approach triggers.",
                AutoSize = true,
                MaximumSize = new Size(740, 0),
                ForeColor = StationTheme.TextSecondary,
                Font = StationTheme.FontBody,
                Margin = new Padding(0, 0, 0, 10)
            };

            _enableToggle.Text = "Enable Crossing Window (Recommended for Finish / Split)";
            _enableToggle.UseMnemonic = false;
            _enableToggle.AutoSize = true;
            _enableToggle.Checked = enabled;
            _enableToggle.Font = StationTheme.FontBodyBold;
            _enableToggle.ForeColor = StationTheme.TextPrimary;
            _enableToggle.Margin = new Padding(0, 6, 18, 4);
            _enableToggle.CheckedChanged += (s, e) => ApplySelection();

            var msLabel = new Label { Text = "Window (ms):", AutoSize = true, ForeColor = StationTheme.TextSecondary, Margin = new Padding(0, 8, 6, 0) };
            _windowMsInput.Minimum = 150;
            _windowMsInput.Maximum = 500;
            _windowMsInput.Increment = 25;
            _windowMsInput.Value = Math.Max(150, Math.Min(500, windowMs));
            _windowMsInput.Width = 72;
            _windowMsInput.BackColor = StationTheme.CardInsetBg;
            _windowMsInput.ForeColor = StationTheme.TextPrimary;
            _windowMsInput.Margin = new Padding(0, 4, 14, 0);
            _windowMsInput.ValueChanged += (s, e) => ApplySelection();

            _statusBadge.AutoSize = true;
            _statusBadge.Padding = new Padding(10, 4, 10, 4);
            _statusBadge.Font = StationTheme.FontCaptionBold;
            _statusBadge.Margin = new Padding(0, 4, 0, 0);

            var topStack = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, RowCount = 2 };
            topStack.Controls.Add(desc, 0, 0);
            topFlow.Controls.Add(_enableToggle);
            topFlow.Controls.Add(msLabel);
            topFlow.Controls.Add(_windowMsInput);
            topFlow.Controls.Add(_statusBadge);
            topStack.Controls.Add(topFlow, 0, 1);
            topCard.Controls.Add(topStack);
            root.Controls.Add(topCard, 0, 0);

            // Live list
            _list.Dock = DockStyle.Fill;
            _list.View = View.Details;
            _list.HideSelection = false;
            StationTheme.ConfigureDarkListView(_list);
            _list.Columns.Add("Chosen Time (UTC)", 130);
            _list.Columns.Add("Chip EPC", 170);
            _list.Columns.Add("Method", 120);
            _list.Columns.Add("Peak Zone", 155);
            _list.Columns.Add("Hits", 54);
            _list.Columns.Add("Peak dBm", 78);
            _list.Columns.Add("Shift (+ms)", 84);
            _list.SelectedIndexChanged += (s, e) =>
            {
                if (_list.SelectedIndices.Count > 0)
                {
                    var idx = _list.SelectedIndices[0];
                    if (idx >= 0 && idx < _records.Length)
                    {
                        _selected = _records[idx];
                        _timelinePanel.Invalidate();
                    }
                }
            };
            root.Controls.Add(_list, 0, 1);

            // Timeline visualizer card
            var timelineCard = new RoundedCardPanel { Dock = DockStyle.Fill, Margin = new Padding(0, 10, 0, 10), Padding = new Padding(12) };
            _timelinePanel.Dock = DockStyle.Fill;
            _timelinePanel.BackColor = StationTheme.CardBg;
            _timelinePanel.Paint += PaintTimeline;
            timelineCard.Controls.Add(_timelinePanel);
            root.Controls.Add(timelineCard, 0, 2);

            // Footer
            var footer = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft, AutoSize = true };
            var closeBtn = StationTheme.CreateButton("Close", StationTheme.NeutralBtn);
            closeBtn.Click += (s, e) => Close();
            footer.Controls.Add(closeBtn);
            root.Controls.Add(footer, 0, 3);

            UpdateStatusBadge();
        }

        private void ApplySelection()
        {
            var on = _enableToggle.Checked;
            var ms = (int)_windowMsInput.Value;
            _bridge.SetCrossingWindowEnabled(on, ms, Math.Max(600, ms * 2));
            _onSettingsChanged?.Invoke(on, ms);
            UpdateStatusBadge();
        }

        private void UpdateStatusBadge()
        {
            if (_enableToggle.Checked)
            {
                _statusBadge.Text = "ACTIVE · " + (int)_windowMsInput.Value + " ms";
                _statusBadge.BackColor = StationTheme.ReadyGreenBg;
                _statusBadge.ForeColor = StationTheme.ReadyGreenText;
            }
            else
            {
                _statusBadge.Text = "OFF · First-Seen";
                _statusBadge.BackColor = StationTheme.StandbySlateBg;
                _statusBadge.ForeColor = StationTheme.StandbySlateText;
            }
        }

        private void RefreshRecords()
        {
            if (IsDisposed || Disposing) return;
            var latest = _bridge.GetRecentCrossingDecisions();
            if (latest.Length == _records.Length && (latest.Length == 0 || (latest[0]?.ChosenUtc == _records[0]?.ChosenUtc && latest[0]?.Epc == _records[0]?.Epc)))
                return;

            _records = latest;
            _list.BeginUpdate();
            _list.Items.Clear();
            foreach (var r in _records)
            {
                var shortTime = r.ChosenUtc.Length >= 23 ? r.ChosenUtc.Substring(11, 12) : r.ChosenUtc;
                var item = new ListViewItem(shortTime);
                item.SubItems.Add(r.Epc.Length > 14 ? ("..." + r.Epc.Substring(r.Epc.Length - 12)) : r.Epc);
                item.SubItems.Add(FormatMethod(r.CrossingMethod));
                item.SubItems.Add(ChuteZoneMapper.FriendlyLabel(r.PeakAntenna));
                item.SubItems.Add(r.HitCount.ToString());
                item.SubItems.Add(r.PeakRssi + " dBm");
                item.SubItems.Add("+" + r.FirstSeenDeltaMs + " ms");
                _list.Items.Add(item);
            }
            _list.EndUpdate();
            if (_selected == null && _records.Length > 0)
            {
                _selected = _records[0];
                _timelinePanel.Invalidate();
            }
        }

        private static string FormatMethod(string method)
        {
            switch (method)
            {
                case "mat-peak": return "Finish Mat Peak";
                case "crossfire-centroid": return "Before/After Mid";
                case "rssi-peak": return "Signal Peak";
                default: return "First Seen";
            }
        }

        private void PaintTimeline(object sender, PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(StationTheme.CardBg);

            if (_selected == null || _selected.Hits == null || _selected.Hits.Length == 0)
            {
                using (var br = new SolidBrush(StationTheme.TextSecondary))
                {
                    g.DrawString("Cross a chip in Live Race mode to inspect individual antenna hits and chosen peak timestamp here.", StationTheme.FontBody, br, 8, 36);
                }
                return;
            }

            var w = Math.Max(200, _timelinePanel.Width - 24);
            var maxMs = Math.Max(300, Math.Max(_selected.WindowDurationMs, _selected.FirstSeenDeltaMs + 20));

            using (var titleBr = new SolidBrush(StationTheme.TextPrimary))
            using (var subBr = new SolidBrush(StationTheme.TextSecondary))
            {
                g.DrawString(
                    "Selected Crossing: " + _selected.Epc + " · " + FormatMethod(_selected.CrossingMethod) + " (+" + _selected.FirstSeenDeltaMs + " ms from first read)",
                    StationTheme.FontBodyBold, titleBr, 8, 4);
                g.DrawString("0 ms (First Read)", StationTheme.FontCaption, subBr, 8, 86);
                g.DrawString(maxMs + " ms", StationTheme.FontCaption, subBr, w - 34, 86);
            }

            // Baseline track
            var trackY = 66;
            using (var trackPen = new Pen(StationTheme.CardBorder, 2F))
            {
                g.DrawLine(trackPen, 12, trackY, 12 + w, trackY);
            }

            // Plot raw antenna hits
            foreach (var hit in _selected.Hits)
            {
                var x = 12 + (int)((hit.OffsetMs / (double)maxMs) * w);
                var strength = Math.Max(0.15, Math.Min(1.0, (hit.Rssi + 78.0) / 36.0));
                var barH = (int)(strength * 34);
                var color = ChuteZoneMapper.IsGroundMat(hit.Antenna) ? StationTheme.TestBlue : StationTheme.ReadyGreen;
                using (var pen = new Pen(color, 4F))
                {
                    g.DrawLine(pen, x, trackY, x, trackY - barH);
                }
            }

            // Chosen crossing marker line (RacePulse Red)
            var chosenX = 12 + (int)((_selected.FirstSeenDeltaMs / (double)maxMs) * w);
            using (var chosenPen = new Pen(StationTheme.BrandRed, 2.5F))
            using (var chosenBr = new SolidBrush(StationTheme.BrandRed))
            {
                g.DrawLine(chosenPen, chosenX, 26, chosenX, trackY + 12);
                g.DrawString("CHOSEN", StationTheme.FontCaptionBold, chosenBr, Math.Max(8, chosenX - 24), 24);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) _refreshTimer.Dispose();
            base.Dispose(disposing);
        }
    }
}
