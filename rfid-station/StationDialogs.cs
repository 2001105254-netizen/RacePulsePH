using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace RacePulseTimingStation
{
    internal sealed class RaceWaveClockSummary
    {
        public string Label { get; set; } = "";
        public string State { get; set; } = "standby";
        public string ElapsedLabel { get; set; } = "00:00:00";
    }

    internal sealed class RaceSummaryState
    {
        public bool Online { get; set; }
        public bool BridgeKeyLoaded { get; set; }
        public bool BridgeConfigured { get; set; }
        public string RaceId { get; set; } = "";
        public string RaceName { get; set; } = "";
        public string Status { get; set; } = "";
        public string ActiveCheckpoint { get; set; } = "";
        public string OperatorLabel { get; set; } = "";
        public int Registered { get; set; }
        public int CheckedIn { get; set; }
        public int Started { get; set; }
        public int OnCourse { get; set; }
        public int Finished { get; set; }
        public int Flagged { get; set; }
        public int LocalRfidEventsCount { get; set; }
        public int LocalChipReadsCount { get; set; }
        public List<RaceWaveClockSummary> WaveClocks { get; set; } = new List<RaceWaveClockSummary>();
    }

    /// <summary>
    /// Guarded confirmation dialog for clearing the active waiting queue.
    /// Requires typing RESET and explicitly reassures operators that the immutable
    /// Daily Blackbox archive is never deleted.
    /// </summary>
    internal sealed class ConfirmResetQueueDialog : Form
    {
        private readonly TextBox _confirmBox = new TextBox();
        private readonly Button _confirmBtn;

        public ConfirmResetQueueDialog(int pendingCount, int deadLetterCount)
        {
            Text = "Clear Waiting Queue";
            Size = new Size(480, 290);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterParent;
            BackColor = StationTheme.CanvasBg;
            ForeColor = StationTheme.TextPrimary;
            Font = StationTheme.FontBody;

            var layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(18),
                ColumnCount = 1,
                RowCount = 5
            };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            Controls.Add(layout);

            var title = StationTheme.CreateHeading("Clear unsent scans in waiting queue?");
            title.ForeColor = StationTheme.ErrorRedText;
            layout.Controls.Add(title, 0, 0);

            var body = new Label
            {
                Text = "Waiting to send: " + pendingCount.ToString("N0") + " · Failed scans: " + deadLetterCount.ToString("N0") + "\r\n\r\n" +
                       "Your immutable Daily Blackbox (archive/scans-YYYYMMDD.ndjson) and already saved scans in RacePulse will NOT be touched.",
                AutoSize = true,
                MaximumSize = new Size(428, 0),
                ForeColor = StationTheme.TextSecondary,
                Margin = new Padding(0, 4, 0, 12)
            };
            layout.Controls.Add(body, 0, 1);

            var prompt = StationTheme.CreateCaption("Type RESET below to confirm:", StationTheme.TextPrimary);
            layout.Controls.Add(prompt, 0, 2);

            _confirmBox.Dock = DockStyle.Fill;
            _confirmBox.BackColor = StationTheme.CardInsetBg;
            _confirmBox.ForeColor = StationTheme.TextPrimary;
            _confirmBox.BorderStyle = BorderStyle.FixedSingle;
            _confirmBox.Margin = new Padding(0, 2, 0, 14);
            layout.Controls.Add(_confirmBox, 0, 3);

            var buttons = new FlowLayoutPanel
            {
                Dock = DockStyle.Bottom,
                FlowDirection = FlowDirection.RightToLeft,
                AutoSize = true
            };
            _confirmBtn = StationTheme.CreateButton("Clear Waiting Queue", StationTheme.BrandRedDark);
            _confirmBtn.Enabled = false;
            _confirmBtn.Click += (s, e) => { DialogResult = DialogResult.OK; Close(); };

            var cancelBtn = StationTheme.CreateButton("Cancel", StationTheme.NeutralBtn);
            cancelBtn.Click += (s, e) => { DialogResult = DialogResult.Cancel; Close(); };

            _confirmBox.TextChanged += (s, e) =>
            {
                var ok = string.Equals(_confirmBox.Text.Trim(), "RESET", StringComparison.Ordinal);
                _confirmBtn.Enabled = ok;
                _confirmBtn.BackColor = ok ? StationTheme.BrandRed : StationTheme.BrandRedDark;
            };

            buttons.Controls.Add(_confirmBtn);
            buttons.Controls.Add(cancelBtn);
            layout.Controls.Add(buttons, 0, 4);
        }
    }
}
