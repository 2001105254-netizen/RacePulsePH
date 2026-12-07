using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using RacePulseRfidBridge;

namespace RacePulseTimingStation
{
    internal sealed class MainForm : Form
    {
        private const int WM_SETREDRAW = 0x000B;
        private const int EM_GETLINECOUNT = 0x00BA;
        private const int MaxPendingLogEntries = 1500;
        private const int ScanLogBurstThrottleThreshold = 400;

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [ThreadStatic]
        private static JavaScriptSerializer _threadJson;

        private static JavaScriptSerializer GetThreadJson()
        {
            var instance = _threadJson;
            if (instance == null)
            {
                instance = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
                _threadJson = instance;
            }
            return instance;
        }

        private sealed class LogEntry
        {
            public string Text { get; set; }
            public Color Color { get; set; }
            public bool IsErrorOrWarning { get; set; }
        }

        private sealed class LocalHealthStatus
        {
            public bool Healthy { get; set; }
            public bool BridgeKeyLoaded { get; set; }
            public bool BridgeConfigured { get; set; }
            public string BridgeRaceId { get; set; } = "";
        }

        private static readonly HttpClient HealthHttpClient = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromMilliseconds(1500) };

        private readonly RfidBridgeService _bridge = new RfidBridgeService();
        private readonly Dictionary<int, Label> _antennaStatus = new Dictionary<int, Label>();
        private readonly Dictionary<int, int> _antennaReadCounts = new Dictionary<int, int>();
        private readonly ConcurrentDictionary<int, int> _pendingAntennaIncrements = new ConcurrentDictionary<int, int>();
        private readonly ConcurrentQueue<LogEntry> _pendingLogEntries = new ConcurrentQueue<LogEntry>();
        private readonly Queue<string> _allLogLines = new Queue<string>();
        private readonly Queue<string> _errorLogLines = new Queue<string>();
        private readonly System.Windows.Forms.Timer _uiRefreshTimer = new System.Windows.Forms.Timer();

        private readonly TextBox _readerIp = new TextBox();
        private readonly NumericUpDown _readerPort = new NumericUpDown();
        private readonly TextBox _endpoint = new TextBox();
        private readonly ComboBox _stationProfile = new ComboBox();
        private readonly NumericUpDown _dedupe = new NumericUpDown();
        private readonly CheckBox _dedupeAcrossAntennas = new CheckBox();
        private readonly TextBox _raceId = new TextBox();
        private readonly TextBox _bridgeKeyBox = new TextBox();
        private readonly Button _toggleKeyButton = new Button();
        private readonly Button _generateKeyButton = new Button();
        private readonly CheckedListBox _antennas = new CheckedListBox();
        private readonly Label _bridgeStatus = new Label();
        private readonly Label _countersLabel = new Label();
        private readonly RichTextBox _logs = new RichTextBox();
        private readonly Button _testButton = new Button();
        private readonly Button _startBridgeButton = new Button();
        private readonly Button _stopBridgeButton = new Button();
        private readonly Button _clearDedupeButton = new Button();
        private readonly Button _replayDeadLetterButton = new Button();
        private readonly Button _flushSpoolKeepButton = new Button();
        private readonly Button _resetQueueButton = new Button();
        private readonly Button _startConsoleButton = new Button();
        private readonly Button _openConsoleButton = new Button();
        private readonly Button _setupPresetsButton = new Button();
        private readonly ToolTip _toolTip = new ToolTip();
        private Process _localConsoleProcess;
        private string _spoolDirectory = "";
        private string _runningConsoleBridgeKey = "";
        private string _runningConsoleRaceId = "";
        private string _boundRaceLabel = "Unbound";
        private string _lastCountersText = "";
        private volatile bool _intentionalServerStop;
        private bool _serverRestartPending;
        private int _unexpectedServerExitCount;
        private long _lastServerStartTick;
        private bool _applyingPreset;
        private bool _resettingQueue;
        private bool _flushingSpoolKeep;
        private CancellationTokenSource _flushSpoolKeepCts;
        private bool _healthPollInFlight;
        private int _healthPollTickCounter;
        private int _pendingLogCount;
        private int _suppressedScanLogsCount;
        private int _totalScansCount;
        private int _totalDeliveredCount;
        private int _totalErrorsCount;
        private int _detectedAntennaPorts;
        private int[] _antennaPowersDbm = new int[0];

        private string SettingsPath
        {
            get
            {
                var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                return Path.Combine(localAppData, "RacePulseTimingStation", "timing-station.config.json");
            }
        }

        private string LegacySettingsPath
        {
            get { return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "timing-station.config.json"); }
        }

        public MainForm()
        {
            Text = "RacePulse Timing Station";
            MinimumSize = new Size(920, 680);
            Size = new Size(1080, 780);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(20, 20, 23);
            ForeColor = Color.White;
            Font = new Font("Segoe UI", 10F);

            BuildInterface();
            LoadSettings();
            _uiRefreshTimer.Interval = 100;
            _uiRefreshTimer.Tick += (sender, args) => FlushPendingUiUpdates();
            _uiRefreshTimer.Start();
            _bridge.LogReceived += BridgeOnLogReceived;
            _bridge.TagRead += BridgeOnTagRead;
            _bridge.HealthChanged += BridgeOnHealthChanged;
            UpdateBridgeState(false);
            Shown += async (sender, args) => await RefreshQueueCountsOnStartupAsync();
            AddLog("Ready. Test the reader first, then start the local console and bridge.", false);
        }

        private void BuildInterface()
        {
            var header = new Panel { Dock = DockStyle.Top, Height = 92, Padding = new Padding(24, 12, 24, 12), BackColor = Color.FromArgb(25, 22, 24) };
            var title = new Label { Text = "Timing Station", Font = new Font("Segoe UI", 18F, FontStyle.Bold), Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, Padding = new Padding(16, 0, 0, 0), ForeColor = Color.White };
            var mark = new PictureBox { Dock = DockStyle.Left, Width = 64, SizeMode = PictureBoxSizeMode.Zoom };
            using (var stream = typeof(MainForm).Assembly.GetManifestResourceStream("RacePulseTimingStation.RacePulseMark.png"))
            {
                if (stream != null)
                {
                    using (var image = Image.FromStream(stream))
                    {
                        mark.Image = new Bitmap(image);
                    }
                }
            }
            mark.Disposed += (sender, args) => mark.Image?.Dispose();
            header.Controls.Add(title);
            ConfigureButton(_setupPresetsButton, "Laptop Setup & Presets", Color.FromArgb(60, 60, 68));
            _setupPresetsButton.Dock = DockStyle.Right;
            _setupPresetsButton.Margin = new Padding(0, 12, 0, 12);
            _setupPresetsButton.Click += (sender, args) => OpenSetupPresetsDialog();
            header.Controls.Add(_setupPresetsButton);
            header.Controls.Add(mark);

            var content = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(24), ColumnCount = 2, RowCount = 1 };
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 48));
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 52));
            content.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            Controls.Add(content);
            Controls.Add(header);

            var settingsPanel = BuildSettingsPanel();
            var monitorPanel = BuildMonitorPanel();
            content.Controls.Add(settingsPanel, 0, 0);
            content.Controls.Add(monitorPanel, 1, 0);
        }

        private Control BuildSettingsPanel()
        {
            var panel = NewPanel();
            panel.AutoScroll = true;
            var layout = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(18), ColumnCount = 2, RowCount = 12 };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 112));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            panel.Controls.Add(layout);

            AddHeading(layout, "READER CONNECTION", 0);
            AddField(layout, "Reader IP", _readerIp, 1);
            _readerPort.Minimum = 1;
            _readerPort.Maximum = 65535;
            _readerPort.Value = 1969;
            AddField(layout, "TCP port", _readerPort, 2);
            AddField(layout, "RacePulse API", _endpoint, 3);

            _stationProfile.DropDownStyle = ComboBoxStyle.DropDownList;
            _stationProfile.BackColor = Color.FromArgb(18, 18, 21);
            _stationProfile.ForeColor = Color.White;
            _stationProfile.Items.AddRange(new object[]
            {
                "Finish Line (4000 ms, ANT1-ANT2)",
                "Mass Start + Mat (750 ms, ANT1-ANT4)",
                "Check-in / Kit Desk (2000 ms, ANT1)",
                "Full 8-Port / Dual Mat (1500 ms, ANT1-ANT8)",
                "Secondary Laptop (LAN Host)",
                "Custom"
            });
            _stationProfile.SelectedIndex = 0;
            _stationProfile.SelectedIndexChanged += (sender, args) => ApplyStationProfileSelection();
            AddField(layout, "Station preset", _stationProfile, 4);

            _dedupe.Minimum = 250;
            _dedupe.Maximum = 60000;
            _dedupe.Increment = 250;
            _dedupe.Value = 4000;
            AddField(layout, "Duplicate guard", _dedupe, 5, "milliseconds");

            _dedupeAcrossAntennas.Text = "Dedupe across all active antennas";
            _dedupeAcrossAntennas.AutoSize = true;
            _dedupeAcrossAntennas.Checked = true;
            _dedupeAcrossAntennas.ForeColor = Color.FromArgb(205, 205, 212);
            _dedupeAcrossAntennas.Margin = new Padding(0, 0, 0, 8);
            layout.Controls.Add(_dedupeAcrossAntennas, 1, 6);

            AddField(layout, "Active Race ID", _raceId, 7, "required unless bound in console");

            _bridgeKeyBox.UseSystemPasswordChar = true;
            _bridgeKeyBox.Width = 210;
            _bridgeKeyBox.BackColor = Color.FromArgb(18, 18, 21);
            _bridgeKeyBox.ForeColor = Color.White;
            var keyWrap = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 0, 0, 8) };
            ConfigureButton(_toggleKeyButton, "Show", Color.FromArgb(60, 60, 68));
            _toggleKeyButton.Height = 28;
            ConfigureButton(_generateKeyButton, "New Key", Color.FromArgb(62, 88, 154));
            _generateKeyButton.Height = 28;
            _toggleKeyButton.Click += (sender, args) =>
            {
                _bridgeKeyBox.UseSystemPasswordChar = !_bridgeKeyBox.UseSystemPasswordChar;
                _toggleKeyButton.Text = _bridgeKeyBox.UseSystemPasswordChar ? "Show" : "Hide";
            };
            _generateKeyButton.Click += (sender, args) =>
            {
                _bridgeKeyBox.Text = BridgeConfig.GenerateSecureBridgeKey();
                AddLog("Generated a new 64-character bridge pairing key.", false);
            };
            keyWrap.Controls.Add(_bridgeKeyBox);
            keyWrap.Controls.Add(_toggleKeyButton);
            keyWrap.Controls.Add(_generateKeyButton);
            layout.Controls.Add(new Label { Text = "Bridge Key", AutoSize = true, Anchor = AnchorStyles.Left, ForeColor = Color.FromArgb(205, 205, 212) }, 0, 8);
            layout.Controls.Add(keyWrap, 1, 8);

            var antennaBox = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.LeftToRight };
            for (var antenna = 1; antenna <= 8; antenna++) _antennas.Items.Add(antenna, antenna <= 2);
            _antennas.MultiColumn = true;
            _antennas.ColumnWidth = 44;
            _antennas.Size = new Size(190, 48);
            _antennas.CheckOnClick = true;
            _antennas.BackColor = Color.FromArgb(27, 27, 31);
            _antennas.ForeColor = Color.White;
            _antennas.BorderStyle = BorderStyle.FixedSingle;
            antennaBox.Controls.Add(_antennas);
            AddField(layout, "Active antennas", antennaBox, 9);

            var helper = new Label
            {
                Text = "Mass Start + Mat preset: ANT1-ANT2 side stands + ANT3-ANT4 ground scanner mat at 750 ms dedupe. Finish preset: ANT1-ANT2 at 4000 ms.",
                AutoSize = true,
                MaximumSize = new Size(380, 0),
                ForeColor = Color.FromArgb(182, 182, 191),
                Padding = new Padding(0, 5, 0, 8)
            };
            layout.Controls.Add(helper, 0, 10);
            layout.SetColumnSpan(helper, 2);

            var actionFlow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.LeftToRight, Padding = new Padding(0, 8, 0, 0) };
            ConfigureButton(_testButton, "Test reader", Color.FromArgb(62, 88, 154));
            ConfigureButton(_startBridgeButton, "Start bridge", Color.FromArgb(212, 62, 50));
            ConfigureButton(_stopBridgeButton, "Stop bridge", Color.FromArgb(80, 80, 88));
            ConfigureButton(_clearDedupeButton, "Clear dedupe (pre-gun)", Color.FromArgb(40, 114, 152));
            ConfigureButton(_replayDeadLetterButton, "Replay failed", Color.FromArgb(130, 88, 28));
            ConfigureButton(_flushSpoolKeepButton, "Send queue (keep spool)", Color.FromArgb(24, 120, 82));
            ConfigureButton(_resetQueueButton, "Reset queue", Color.FromArgb(148, 44, 44));
            _clearDedupeButton.Enabled = false;
            _replayDeadLetterButton.Enabled = false;
            _flushSpoolKeepButton.Enabled = false;
            _resetQueueButton.Enabled = false;
            _toolTip.SetToolTip(_flushSpoolKeepButton, "Send queued scans to RacePulse without connecting the RFID reader and without deleting spool.ndjson.");
            _toolTip.SetToolTip(_resetQueueButton, "Discard all unsent queued and failed scans from this station's local spool.");
            _testButton.Click += async (sender, args) => { try { await TestReaderAsync(); } catch (Exception ex) { if (!IsDisposed && !Disposing) AddLog(ex.Message, true); } };
            _startBridgeButton.Click += async (sender, args) => { try { await StartBridgeAsync(); } catch (Exception ex) { if (!IsDisposed && !Disposing) AddLog(ex.Message, true); } };
            _stopBridgeButton.Click += (sender, args) => StopBridge();
            _clearDedupeButton.Click += (sender, args) => _bridge.ResetDedupeCache();
            _replayDeadLetterButton.Click += (sender, args) => ReplayDeadLetter();
            _flushSpoolKeepButton.Click += async (sender, args) => { try { await FlushSpoolKeepAsync(); } catch (Exception ex) { if (!IsDisposed && !Disposing) AddLog("Spool push failed: " + ex.Message, true); } };
            _resetQueueButton.Click += async (sender, args) => { try { await ResetQueueAsync(); } catch (Exception ex) { if (!IsDisposed && !Disposing) AddLog("Queue reset failed: " + ex.Message, true); } };
            actionFlow.Controls.Add(_testButton);
            actionFlow.Controls.Add(_startBridgeButton);
            actionFlow.Controls.Add(_stopBridgeButton);
            actionFlow.Controls.Add(_clearDedupeButton);
            actionFlow.Controls.Add(_replayDeadLetterButton);
            actionFlow.Controls.Add(_flushSpoolKeepButton);
            actionFlow.Controls.Add(_resetQueueButton);
            layout.Controls.Add(actionFlow, 0, 11);
            layout.SetColumnSpan(actionFlow, 2);
            return panel;
        }

        private Control BuildMonitorPanel()
        {
            var panel = NewPanel();
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(18), ColumnCount = 1, RowCount = 7 };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            panel.Controls.Add(layout);

            AddHeading(layout, "RACE DAY CONTROLS", 0);
            _bridgeStatus.AutoSize = true;
            _bridgeStatus.MaximumSize = new Size(560, 0);
            _bridgeStatus.Padding = new Padding(12, 8, 12, 8);
            _bridgeStatus.Margin = new Padding(0, 0, 0, 10);
            var statusMenu = new ContextMenuStrip();
            statusMenu.Items.Add("Copy Status", null, (s, e) => { if (!string.IsNullOrWhiteSpace(_bridgeStatus.Text)) SafeSetClipboardText(_bridgeStatus.Text); });
            _bridgeStatus.ContextMenuStrip = statusMenu;
            layout.Controls.Add(_bridgeStatus, 0, 1);

            var consoleActions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 0, 0, 10) };
            ConfigureButton(_startConsoleButton, "Start local RacePulse", Color.FromArgb(62, 88, 154));
            ConfigureButton(_openConsoleButton, "Open Timing Console", Color.FromArgb(212, 62, 50));
            _startConsoleButton.Click += async (sender, args) => { try { await StartLocalConsoleAsync(); } catch (Exception ex) { if (!IsDisposed && !Disposing) AddLog(ex.Message, true); } };
            _openConsoleButton.Click += async (sender, args) => { try { await OpenTimingConsoleAsync(); } catch (Exception ex) { if (!IsDisposed && !Disposing) AddLog(ex.Message, true); } };
            consoleActions.Controls.Add(_startConsoleButton);
            consoleActions.Controls.Add(_openConsoleButton);
            layout.Controls.Add(consoleActions, 0, 2);

            var antennaHeader = new Label
            {
                Text = "ANTENNA STATUS & SCAN COUNTS (ANT1-ANT8)",
                AutoSize = true,
                Font = new Font("Segoe UI", 8.5F, FontStyle.Bold),
                ForeColor = Color.FromArgb(182, 182, 191),
                Margin = new Padding(0, 0, 0, 6)
            };
            layout.Controls.Add(antennaHeader, 0, 3);

            var antennaGrid = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 0, 0, 8) };
            for (var antenna = 1; antenna <= 8; antenna++)
            {
                var card = new Label
                {
                    AutoSize = false,
                    Width = 92,
                    Height = 58,
                    Margin = new Padding(0, 0, 8, 8),
                    Padding = new Padding(8, 6, 8, 6),
                    BorderStyle = BorderStyle.FixedSingle,
                    BackColor = Color.FromArgb(28, 28, 33),
                    ForeColor = Color.FromArgb(160, 160, 168),
                    Text = "ANT" + antenna + "\r\nWaiting"
                };
                _antennaStatus[antenna] = card;
                antennaGrid.Controls.Add(card);
            }
            layout.Controls.Add(antennaGrid, 0, 4);

            var logHeaderPanel = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, RowCount = 2, Margin = new Padding(0, 0, 0, 6) };
            var logHeaderRow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true };
            logHeaderRow.Controls.Add(new Label
            {
                Text = "LIVE LOG (SCANS, DELIVERY & ERRORS)",
                AutoSize = true,
                Font = new Font("Segoe UI", 8.5F, FontStyle.Bold),
                ForeColor = Color.FromArgb(182, 182, 191),
                Padding = new Padding(0, 4, 12, 0)
            });
            _countersLabel.AutoSize = true;
            _countersLabel.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            _countersLabel.ForeColor = Color.FromArgb(160, 210, 255);
            _countersLabel.Padding = new Padding(0, 4, 0, 0);
            _countersLabel.Text = "Scans: 0 | Delivered: 0 | Queued: 0 | Errors: 0 | Race: Unbound";
            logHeaderRow.Controls.Add(_countersLabel);

            var logToolbar = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 4, 0, 0) };
            logToolbar.Controls.Add(CreateLogToolButton("Copy Selected", Color.FromArgb(60, 60, 68), (s, e) => CopySelectedLogs()));
            logToolbar.Controls.Add(CreateLogToolButton("Copy All", Color.FromArgb(62, 88, 154), (s, e) => CopyAllLogs()));
            logToolbar.Controls.Add(CreateLogToolButton("Copy Errors", Color.FromArgb(164, 58, 48), (s, e) => CopyErrorLogs()));
            logToolbar.Controls.Add(CreateLogToolButton("Clear View", Color.FromArgb(52, 52, 60), (s, e) => ClearLogView()));

            logHeaderPanel.Controls.Add(logHeaderRow, 0, 0);
            logHeaderPanel.Controls.Add(logToolbar, 0, 1);
            layout.Controls.Add(logHeaderPanel, 0, 5);

            _logs.Dock = DockStyle.Fill;
            _logs.ReadOnly = true;
            _logs.WordWrap = false;
            _logs.DetectUrls = false;
            _logs.ScrollBars = RichTextBoxScrollBars.Both;
            _logs.Font = new Font("Consolas", 9.25F);
            _logs.BackColor = Color.FromArgb(12, 12, 14);
            _logs.ForeColor = Color.FromArgb(224, 224, 228);
            _logs.BorderStyle = BorderStyle.FixedSingle;
            var logMenu = new ContextMenuStrip();
            logMenu.Items.Add("Copy Selected", null, (s, e) => CopySelectedLogs());
            logMenu.Items.Add("Copy All Logs", null, (s, e) => CopyAllLogs());
            logMenu.Items.Add("Copy Errors Only", null, (s, e) => CopyErrorLogs());
            logMenu.Items.Add(new ToolStripSeparator());
            logMenu.Items.Add("Clear View", null, (s, e) => ClearLogView());
            _logs.ContextMenuStrip = logMenu;
            layout.Controls.Add(_logs, 0, 6);
            return panel;
        }

        private static Button CreateLogToolButton(string text, Color color, EventHandler onClick)
        {
            var btn = new Button();
            ConfigureButton(btn, text, color);
            btn.Height = 26;
            btn.Font = new Font("Segoe UI", 8.25F, FontStyle.Bold);
            btn.Padding = new Padding(8, 0, 8, 0);
            btn.Margin = new Padding(0, 0, 6, 0);
            btn.Click += onClick;
            return btn;
        }

        private static Panel NewPanel()
        {
            return new Panel { Dock = DockStyle.Fill, Margin = new Padding(0, 0, 16, 0), BackColor = Color.FromArgb(29, 29, 33), BorderStyle = BorderStyle.FixedSingle };
        }

        private static void AddHeading(TableLayoutPanel layout, string title, int row)
        {
            var heading = new Label { Text = title, AutoSize = true, Font = new Font("Segoe UI", 11F, FontStyle.Bold), ForeColor = Color.FromArgb(255, 91, 75), Margin = new Padding(0, 0, 0, 15) };
            layout.Controls.Add(heading, 0, row);
            layout.SetColumnSpan(heading, layout.ColumnCount);
        }

        private static void AddField(TableLayoutPanel layout, string label, Control field, int row, string suffix = null)
        {
            var caption = new Label { Text = label, AutoSize = true, Anchor = AnchorStyles.Left, ForeColor = Color.FromArgb(205, 205, 212) };
            field.Dock = DockStyle.Fill;
            field.Margin = new Padding(0, 0, 0, 8);
            if (field is TextBox) { field.BackColor = Color.FromArgb(18, 18, 21); field.ForeColor = Color.White; }
            if (suffix != null)
            {
                var wrap = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true };
                field.Width = 145;
                field.Dock = DockStyle.None;
                wrap.Controls.Add(field);
                wrap.Controls.Add(new Label { Text = suffix, AutoSize = true, Padding = new Padding(8, 6, 0, 0), ForeColor = Color.FromArgb(170, 170, 180) });
                layout.Controls.Add(wrap, 1, row);
            }
            else layout.Controls.Add(field, 1, row);
            layout.Controls.Add(caption, 0, row);
        }

        private static void ConfigureButton(Button button, string text, Color color)
        {
            button.Text = text;
            button.AutoSize = true;
            button.Height = 38;
            button.Padding = new Padding(12, 2, 12, 2);
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderSize = 0;
            button.BackColor = color;
            button.ForeColor = Color.White;
            button.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
        }

        private void LoadSettings()
        {
            var config = new BridgeConfig();
            try
            {
                var sourcePath = File.Exists(SettingsPath)
                    ? SettingsPath
                    : (File.Exists(LegacySettingsPath) ? LegacySettingsPath : null);
                if (sourcePath != null) config = GetThreadJson().Deserialize<BridgeConfig>(File.ReadAllText(sourcePath));
            }
            catch (Exception ex)
            {
                AddLog("Could not read saved settings: " + ex.Message, true);
            }
            config = config ?? new BridgeConfig();
            if (string.IsNullOrWhiteSpace(config.BridgeKey) || config.BridgeKey.Trim().Length < 32)
            {
                config.BridgeKey = BridgeConfig.GenerateSecureBridgeKey();
                try { SaveSettings(config); } catch { }
            }
            ApplyConfig(config);
        }

        private static readonly string[] ProfileKeys = new[]
        {
            "finish-standard",
            "start-burst",
            "checkin-desk",
            "full-8port",
            "lan-client",
            "custom"
        };

        private void ApplyStationProfileSelection()
        {
            if (_applyingPreset) return;
            _applyingPreset = true;
            try
            {
                switch (_stationProfile.SelectedIndex)
                {
                    case 0:
                        ApplyAntennaAndDedupePreset(4000, new[] { 1, 2 }, "Finish Line (4000 ms dedupe, ANT1-ANT2)");
                        break;
                    case 1:
                        ApplyAntennaAndDedupePreset(750, new[] { 1, 2, 3, 4 }, "Mass Start + Mat (750 ms dedupe, ANT1-ANT4)");
                        break;
                    case 2:
                        ApplyAntennaAndDedupePreset(2000, new[] { 1 }, "Check-in / Kit Desk (2000 ms dedupe, ANT1)");
                        break;
                    case 3:
                        ApplyAntennaAndDedupePreset(1500, new[] { 1, 2, 3, 4, 5, 6, 7, 8 }, "Full 8-Port / Dual Mat (1500 ms dedupe, ANT1-ANT8)");
                        break;
                    case 4:
                        AddLog("Secondary Laptop (LAN Host): set RacePulse API to http://<PRIMARY_LAPTOP_IP>:3000/api/rfid-events or click Laptop Setup & Presets.", false, BridgeLogCategory.System);
                        break;
                }
            }
            finally
            {
                _applyingPreset = false;
            }
        }

        private void ApplyAntennaAndDedupePreset(int dedupeMs, int[] antennas, string label)
        {
            _dedupe.Value = dedupeMs;
            _dedupeAcrossAntennas.Checked = true;
            var activeSet = new HashSet<int>(antennas);
            for (var index = 0; index < _antennas.Items.Count; index++)
                _antennas.SetItemChecked(index, activeSet.Contains((int)_antennas.Items[index]));
            AddLog("Applied " + label + " preset.", false, BridgeLogCategory.System);
        }

        private string SelectedStationProfileKey()
        {
            var idx = _stationProfile.SelectedIndex;
            return idx >= 0 && idx < ProfileKeys.Length ? ProfileKeys[idx] : "custom";
        }

        private void ApplyConfig(BridgeConfig config)
        {
            _applyingPreset = true;
            try
            {
                _spoolDirectory = config.SpoolDirectory ?? "";
                _bridgeKeyBox.Text = config.BridgeKey ?? "";
                _readerIp.Text = config.ReaderIp ?? "192.168.0.128";
                _readerPort.Value = Math.Max(_readerPort.Minimum, Math.Min(_readerPort.Maximum, config.ReaderPort));
                _endpoint.Text = config.RacePulseEndpoint ?? "http://127.0.0.1:3000/api/rfid-events";
                _dedupe.Value = Math.Max(_dedupe.Minimum, Math.Min(_dedupe.Maximum, config.DedupeMilliseconds));
                _dedupeAcrossAntennas.Checked = config.DedupeAcrossAntennas;
                _raceId.Text = config.RaceId ?? "";
                var profile = (config.StationProfile ?? "finish-standard").Trim().ToLowerInvariant();
                var idx = Array.IndexOf(ProfileKeys, profile);
                _stationProfile.SelectedIndex = idx >= 0 ? idx : 0;
                for (var index = 0; index < _antennas.Items.Count; index++)
                    _antennas.SetItemChecked(index, (config.Antennas ?? new int[0]).Contains((int)_antennas.Items[index]));
            }
            finally
            {
                _applyingPreset = false;
            }
        }

        private void OpenSetupPresetsDialog()
        {
            using (var dialog = new SetupPresetsForm(ReadConfig(), _bridge, applied =>
            {
                ApplyConfig(applied);
                try
                {
                    SaveSettings(applied);
                }
                catch (Exception ex)
                {
                    AddLog("Could not save updated station settings: " + ex.Message, true);
                }
            }))
            {
                dialog.ShowDialog(this);
            }
            UpdateQueueButtons(_bridge.PendingCount, _bridge.DeadLetterCount);
            UpdateCountersLabel();
        }

        private BridgeConfig ReadConfig()
        {
            return new BridgeConfig
            {
                ReaderIp = _readerIp.Text.Trim(),
                ReaderPort = Decimal.ToInt32(_readerPort.Value),
                RacePulseEndpoint = _endpoint.Text.Trim(),
                DedupeMilliseconds = Decimal.ToInt32(_dedupe.Value),
                DedupeAcrossAntennas = _dedupeAcrossAntennas.Checked,
                StationProfile = SelectedStationProfileKey(),
                RaceId = _raceId.Text.Trim(),
                Antennas = _antennas.CheckedItems.Cast<int>().OrderBy(antenna => antenna).ToArray(),
                BridgeKey = _bridgeKeyBox.Text.Trim(),
                SpoolDirectory = _spoolDirectory
            };
        }

        private void SaveSettings(BridgeConfig config)
        {
            BridgeConfig.Validate(config);
            var settingsDirectory = Path.GetDirectoryName(SettingsPath);
            if (!string.IsNullOrEmpty(settingsDirectory))
                Directory.CreateDirectory(settingsDirectory);
            var tmpPath = SettingsPath + ".tmp";
            File.WriteAllText(tmpPath, GetThreadJson().Serialize(config));
            File.Copy(tmpPath, SettingsPath, true);
            File.Delete(tmpPath);
            AddLog("Settings saved to user application data.", false);
        }

        private async Task TestReaderAsync()
        {
            if (IsDisposed || Disposing) return;
            try
            {
                var config = ReadConfig();
                SaveSettings(config);
                _testButton.Enabled = false;
                AddLog("Testing reader connection…", false, BridgeLogCategory.Reader);
                var result = await Task.Run(() => _bridge.TestConnection(config));
                if (IsDisposed || Disposing) return;
                AddLog(result.Message, !result.Success, result.Success ? BridgeLogCategory.Reader : BridgeLogCategory.Error);
                if (result.Success)
                {
                    _detectedAntennaPorts = result.DetectedAntennaPorts;
                    _antennaPowersDbm = result.AntennaPowersDbm ?? new int[0];
                    UpdateAntennaDetectionCards(
                        result.ConfiguredAntennas != null && result.ConfiguredAntennas.Length > 0 ? result.ConfiguredAntennas : config.Antennas,
                        _detectedAntennaPorts,
                        _antennaPowersDbm,
                        _bridge.IsRunning);
                }
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    AddLog(ex.Message, true);
            }
            finally
            {
                if (!IsDisposed && !Disposing)
                    _testButton.Enabled = true;
            }
        }

        private async Task StartBridgeAsync()
        {
            if (IsDisposed || Disposing) return;
            try
            {
                var config = ReadConfig();
                if (string.IsNullOrWhiteSpace(config.BridgeKey) || config.BridgeKey.Length < 32)
                {
                    config.BridgeKey = BridgeConfig.GenerateSecureBridgeKey();
                    _bridgeKeyBox.Text = config.BridgeKey;
                }
                SaveSettings(config);
                _startBridgeButton.Enabled = false;
                _testButton.Enabled = false;

                Uri endpointUri;
                if (Uri.TryCreate(config.RacePulseEndpoint, UriKind.Absolute, out endpointUri) && endpointUri.IsLoopback)
                {
                    var localReady = await StartLocalConsoleAsync(true);
                    if (IsDisposed || Disposing) return;
                    if (!localReady)
                    {
                        UpdateBridgeState(false);
                        return;
                    }
                }

                _antennaReadCounts.Clear();
                _totalScansCount = 0;
                _totalDeliveredCount = 0;
                int ignored;
                foreach (var key in _pendingAntennaIncrements.Keys.ToArray())
                    _pendingAntennaIncrements.TryRemove(key, out ignored);
                AddLog("Starting RFID bridge…", false, BridgeLogCategory.Reader);
                await Task.Run(() => _bridge.Start(config));
                if (IsDisposed || Disposing) return;
                _detectedAntennaPorts = _bridge.DetectedAntennaPorts;
                _antennaPowersDbm = _bridge.AntennaPowersDbm ?? new int[0];
                UpdateBridgeState(true);
                UpdateAntennaDetectionCards(config.Antennas, _detectedAntennaPorts, _antennaPowersDbm, true);
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                {
                    AddLog(ex.Message, true);
                    UpdateBridgeState(false);
                }
            }
        }

        private void UpdateAntennaDetectionCards(int[] activeAntennas, int detectedPortCount, int[] antennaPowersDbm, bool isLive)
        {
            var activeSet = new HashSet<int>(activeAntennas ?? new int[0]);
            for (var antenna = 1; antenna <= 8; antenna++)
            {
                Label card;
                if (!_antennaStatus.TryGetValue(antenna, out card))
                    continue;

                int count;
                if (isLive && _antennaReadCounts.TryGetValue(antenna, out count) && count > 0)
                {
                    card.Text = "ANT" + antenna + "\r\n" + count + " read(s)";
                    card.BackColor = Color.FromArgb(17, 78, 56);
                    card.ForeColor = Color.FromArgb(92, 240, 178);
                }
                else if (detectedPortCount > 0 && antenna > detectedPortCount)
                {
                    card.Text = "ANT" + antenna + "\r\nN/A";
                    card.BackColor = Color.FromArgb(24, 24, 28);
                    card.ForeColor = Color.FromArgb(105, 105, 115);
                }
                else if (activeSet.Contains(antenna))
                {
                    var powerSuffix = (antennaPowersDbm != null && antenna >= 1 && antenna <= antennaPowersDbm.Length)
                        ? (" " + antennaPowersDbm[antenna - 1] + "dBm")
                        : "";
                    card.Text = "ANT" + antenna + "\r\n" + (isLive ? "Live" : "Ready") + powerSuffix;
                    card.BackColor = Color.FromArgb(24, 54, 86);
                    card.ForeColor = Color.FromArgb(147, 197, 253);
                }
                else
                {
                    card.Text = "ANT" + antenna + "\r\nOff";
                    card.BackColor = Color.FromArgb(28, 28, 33);
                    card.ForeColor = Color.FromArgb(130, 130, 140);
                }
            }
        }

        private void StopBridge()
        {
            _bridge.Stop();
            UpdateBridgeState(false);
            UpdateCountersLabel();
        }

        private void ReplayDeadLetter()
        {
            var count = _bridge.ReplayDeadLetter(_spoolDirectory);
            if (count == 0)
            {
                AddLog("No failed scans found in dead-letter spool.", false);
            }
            UpdateQueueButtons(_bridge.PendingCount, _bridge.DeadLetterCount);
            UpdateCountersLabel();
        }

        private async Task RefreshQueueCountsOnStartupAsync()
        {
            if (IsDisposed || Disposing) return;
            try
            {
                var counts = await Task.Run(() => _bridge.GetQueueCounts(_spoolDirectory));
                if (IsDisposed || Disposing) return;
                UpdateQueueButtons(counts.PendingCount, counts.DeadLetterCount);
                UpdateCountersLabel();
                if (counts.TotalCount > 0)
                {
                    AddLog("Found " + counts.PendingCount + " queued and " + counts.DeadLetterCount + " failed scan(s) in local spool. Click Send queue (keep spool) to push without the reader, or open Timing Console -> Recover Spool to import spool.ndjson directly.", false, BridgeLogCategory.Warning);
                }
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    AddLog("Could not inspect local spool counts: " + ex.Message, false, BridgeLogCategory.Warning);
            }
        }

        private async Task ResetQueueAsync()
        {
            if (_resettingQueue || IsDisposed || Disposing) return;
            var counts = await Task.Run(() => _bridge.GetQueueCounts(_spoolDirectory));
            if (IsDisposed || Disposing) return;

            if (counts.TotalCount == 0)
            {
                AddLog("Queue is already empty (0 queued, 0 failed).", false, BridgeLogCategory.System);
                UpdateQueueButtons(0, 0);
                UpdateCountersLabel();
                return;
            }

            var message = "Discard all unsent scans in this station's local queue?\r\n\r\n" +
                "- Queued pending delivery: " + counts.PendingCount + "\r\n" +
                "- Failed (dead-letter): " + counts.DeadLetterCount + "\r\n" +
                "- Total scans to discard: " + counts.TotalCount + "\r\n\r\n" +
                "This removes only local unsent/failed bridge scans and cannot be undone. Already delivered scans in RacePulse are not affected.";
            var confirm = MessageBox.Show(
                this,
                message,
                "Confirm Reset Queue",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2);
            if (confirm != DialogResult.Yes) return;

            _resettingQueue = true;
            UpdateQueueButtons(counts.PendingCount, counts.DeadLetterCount);
            try
            {
                await Task.Run(() => _bridge.ResetQueues(_spoolDirectory, true));
            }
            finally
            {
                _resettingQueue = false;
                if (!IsDisposed && !Disposing)
                {
                    UpdateQueueButtons(_bridge.PendingCount, _bridge.DeadLetterCount);
                    UpdateCountersLabel();
                }
            }
        }

        private async Task FlushSpoolKeepAsync()
        {
            if (IsDisposed || Disposing) return;
            if (_flushingSpoolKeep)
            {
                if (_flushSpoolKeepCts != null)
                {
                    AddLog("Stopping non-destructive spool push…", false, BridgeLogCategory.Warning);
                    _flushSpoolKeepCts.Cancel();
                }
                return;
            }
            if (_bridge.IsRunning)
            {
                AddLog("Stop the live reader bridge before running readerless Send queue (keep spool).", false, BridgeLogCategory.Warning);
                return;
            }

            var config = ReadConfig();
            if (string.IsNullOrWhiteSpace(config.BridgeKey) || config.BridgeKey.Length < 32)
            {
                config.BridgeKey = BridgeConfig.GenerateSecureBridgeKey();
                _bridgeKeyBox.Text = config.BridgeKey;
            }
            SaveSettings(config);

            var counts = await Task.Run(() => _bridge.GetQueueCounts(config.SpoolDirectory));
            if (IsDisposed || Disposing) return;
            if (counts.TotalCount == 0)
            {
                AddLog("No queued or failed scans found in local spool.", false, BridgeLogCategory.System);
                return;
            }

            Uri endpointUri;
            if (Uri.TryCreate(config.RacePulseEndpoint, UriKind.Absolute, out endpointUri) && endpointUri.IsLoopback)
            {
                var localReady = await StartLocalConsoleAsync(true);
                if (IsDisposed || Disposing || !localReady) return;
            }

            _flushingSpoolKeep = true;
            _flushSpoolKeepCts = new CancellationTokenSource();
            var token = _flushSpoolKeepCts.Token;
            UpdateQueueButtons(counts.PendingCount, counts.DeadLetterCount);
            _startBridgeButton.Enabled = false;
            _bridgeStatus.Text = "SENDING QUEUED SCANS (SPOOL PRESERVED)…";
            _bridgeStatus.BackColor = Color.FromArgb(24, 54, 86);
            _bridgeStatus.ForeColor = Color.FromArgb(147, 197, 253);
            AddLog("Sending queued scans to " + config.RacePulseEndpoint + " without connecting the reader (spool.ndjson will NOT be deleted)…", false, BridgeLogCategory.System);

            try
            {
                var result = await Task.Run(() => _bridge.FlushSpoolPreservingQueue(
                    config,
                    true,
                    false,
                    token,
                    progress => SafeUi(() =>
                    {
                        if (!string.IsNullOrWhiteSpace(progress.StatusMessage))
                            _bridgeStatus.Text = progress.StatusMessage.ToUpperInvariant();
                    })));
                if (IsDisposed || Disposing) return;

                if (!result.Cancelled && string.IsNullOrEmpty(result.StoppedReason) && result.DeliveredCount == 0 && result.SkippedAlreadySentCount > 0)
                {
                    var resend = MessageBox.Show(
                        this,
                        "All " + result.SkippedAlreadySentCount + " scan(s) in spool.ndjson were already pushed in an earlier non-destructive run.\r\n\r\n" +
                        "Re-send all " + result.TotalCandidateCount + " scan(s) to RacePulse again? (Duplicates are ignored safely by ID, and spool.ndjson is never deleted.)",
                        "Re-send Spooled Scans",
                        MessageBoxButtons.YesNo,
                        MessageBoxIcon.Question,
                        MessageBoxDefaultButton.Button2);
                    if (resend == DialogResult.Yes && !IsDisposed && !Disposing)
                    {
                        result = await Task.Run(() => _bridge.FlushSpoolPreservingQueue(
                            config,
                            true,
                            true,
                            token,
                            progress => SafeUi(() =>
                            {
                                if (!string.IsNullOrWhiteSpace(progress.StatusMessage))
                                    _bridgeStatus.Text = progress.StatusMessage.ToUpperInvariant();
                            })));
                        if (IsDisposed || Disposing) return;
                    }
                }

                if (string.IsNullOrEmpty(result.StoppedReason))
                {
                    AddLog("Non-destructive push complete: delivered " + result.DeliveredCount + " of " + result.TotalCandidateCount + " scan(s) (skipped already-sent: " + result.SkippedAlreadySentCount + ", failed: " + result.FailedCount + "). spool.ndjson remains intact. Open Timing Console -> Recover Spool to commit them to the race database.", false, BridgeLogCategory.Delivery);
                }
                else
                {
                    AddLog("Non-destructive push paused (" + result.DeliveredCount + " sent so far; spool preserved): " + result.StoppedReason, !result.Cancelled, BridgeLogCategory.Warning);
                }
            }
            finally
            {
                _flushingSpoolKeep = false;
                if (_flushSpoolKeepCts != null)
                {
                    _flushSpoolKeepCts.Dispose();
                    _flushSpoolKeepCts = null;
                }
                if (!IsDisposed && !Disposing)
                {
                    UpdateBridgeState(_bridge.IsRunning);
                    UpdateCountersLabel();
                }
            }
        }

        private void UpdateQueueButtons(int pendingCount, int deadLetterCount)
        {
            var nextReplayText = deadLetterCount > 0 ? "Replay failed (" + deadLetterCount + ")" : "Replay failed";
            if (!string.Equals(_replayDeadLetterButton.Text, nextReplayText, StringComparison.Ordinal))
                _replayDeadLetterButton.Text = nextReplayText;

            var nextReplayEnabled = !_resettingQueue && !_flushingSpoolKeep && deadLetterCount > 0;
            if (_replayDeadLetterButton.Enabled != nextReplayEnabled)
                _replayDeadLetterButton.Enabled = nextReplayEnabled;

            var nextFlushText = _flushingSpoolKeep
                ? "Stop sending"
                : (pendingCount + deadLetterCount) > 0
                    ? "Send queue (" + (pendingCount + deadLetterCount) + ", keep spool)"
                    : "Send queue (keep spool)";
            if (!string.Equals(_flushSpoolKeepButton.Text, nextFlushText, StringComparison.Ordinal))
                _flushSpoolKeepButton.Text = nextFlushText;
            var nextFlushEnabled = _flushingSpoolKeep || (!_resettingQueue && !_bridge.IsRunning && (pendingCount + deadLetterCount) > 0);
            if (_flushSpoolKeepButton.Enabled != nextFlushEnabled)
                _flushSpoolKeepButton.Enabled = nextFlushEnabled;

            var nextResetEnabled = !_resettingQueue && !_flushingSpoolKeep && (pendingCount + deadLetterCount) > 0;
            if (_resetQueueButton.Enabled != nextResetEnabled)
                _resetQueueButton.Enabled = nextResetEnabled;
        }

        private void UpdateBridgeState(bool isRunning)
        {
            _bridgeStatus.Text = isRunning ? "BRIDGE LIVE: reads will be sent to RacePulse" : "BRIDGE STOPPED: no RFID reads are being sent";
            _bridgeStatus.BackColor = isRunning ? Color.FromArgb(18, 76, 55) : Color.FromArgb(70, 35, 37);
            _bridgeStatus.ForeColor = isRunning ? Color.FromArgb(74, 238, 171) : Color.FromArgb(255, 160, 153);
            _startBridgeButton.Enabled = !isRunning;
            _stopBridgeButton.Enabled = isRunning;
            _clearDedupeButton.Enabled = isRunning;
            _stationProfile.Enabled = !isRunning;
            _testButton.Enabled = !isRunning;
            UpdateQueueButtons(_bridge.PendingCount, _bridge.DeadLetterCount);
        }

        private void BridgeOnHealthChanged(object sender, BridgeHealthEventArgs args)
        {
            SafeUi(() =>
            {
                UpdateQueueButtons(args.PendingCount, args.DeadLetterCount);
                if (!_bridge.IsRunning && args.State == BridgeHealthState.Stopped)
                {
                    UpdateBridgeState(false);
                    return;
                }
                if (args.State == BridgeHealthState.WaitingForRace)
                {
                    _bridgeStatus.Text = "WAITING FOR RACE: " + args.Detail;
                    _bridgeStatus.BackColor = Color.FromArgb(108, 66, 16);
                    _bridgeStatus.ForeColor = Color.FromArgb(255, 224, 130);
                }
                else if (args.State == BridgeHealthState.AuthError || args.State == BridgeHealthState.EndpointError || args.State == BridgeHealthState.Reconnecting)
                {
                    _bridgeStatus.Text = args.State == BridgeHealthState.Reconnecting
                        ? "RECONNECTING READER (" + args.PendingCount + " spooled)"
                        : "BRIDGE ALERT: " + args.Detail + " (" + args.PendingCount + " spooled)";
                    _bridgeStatus.BackColor = Color.FromArgb(108, 66, 16);
                    _bridgeStatus.ForeColor = Color.FromArgb(255, 224, 130);
                }
                else if (args.State == BridgeHealthState.Connected)
                {
                    _bridgeStatus.Text = args.PendingCount > 0
                        ? "BRIDGE LIVE (" + args.PendingCount + " queued)"
                        : "BRIDGE LIVE: reads will be sent to RacePulse";
                    _bridgeStatus.BackColor = Color.FromArgb(18, 76, 55);
                    _bridgeStatus.ForeColor = Color.FromArgb(74, 238, 171);
                }
            });
        }

        private async Task<bool> StartLocalConsoleAsync(bool forceRestartIfMismatched = false)
        {
            if (IsDisposed || Disposing) return false;
            var bridgeKey = _bridgeKeyBox.Text.Trim();
            var raceId = _raceId.Text.Trim();

            if (_localConsoleProcess != null && !_localConsoleProcess.HasExited)
            {
                var keyMatched = string.Equals(_runningConsoleBridgeKey, bridgeKey, StringComparison.Ordinal);
                var raceMatched = string.Equals(_runningConsoleRaceId, raceId, StringComparison.Ordinal);
                if (!forceRestartIfMismatched || (keyMatched && raceMatched))
                {
                    if (!forceRestartIfMismatched)
                        AddLog("Local RacePulse is already running.", false, BridgeLogCategory.Server);
                    return true;
                }
                AddLog("Restarting local RacePulse to apply updated Bridge Key / Race ID…", false, BridgeLogCategory.Server);
                StopLocalConsoleProcess();
            }

            var baseDirectory = AppDomain.CurrentDomain.BaseDirectory;
            LocalConsolePackage package;
            if (!LocalConsoleLocator.TryResolve(baseDirectory, out package))
            {
                AddLog("Local RacePulse package is missing (checked " + baseDirectory + " and parent release/dist folders). Run rfid-station\\package-station.ps1.", true);
                return false;
            }

            if (IsLocalPortInUse(3000))
            {
                var health = await GetLocalHealthStatusAsync();
                if (IsDisposed || Disposing) return false;
                if (health.Healthy && health.BridgeKeyLoaded && !forceRestartIfMismatched)
                {
                    AddLog("Local RacePulse is already online at http://127.0.0.1:3000.", false, BridgeLogCategory.Server);
                    return true;
                }
                if (health.Healthy && package.IsBundledRuntime)
                {
                    StopOrphanedLocalConsole(package.NodePath);
                }
                else if (!health.Healthy)
                {
                    AddLog("Port 3000 is already in use by another application. Close the other server on port 3000, then click Start local RacePulse again.", true);
                    return false;
                }
                else if (forceRestartIfMismatched && !health.BridgeKeyLoaded)
                {
                    AddLog("Port 3000 is running a RacePulse server without a Bridge Key. Stop it and click Start local RacePulse.", true);
                    return false;
                }
            }
            else if (package.IsBundledRuntime)
            {
                StopOrphanedLocalConsole(package.NodePath);
            }

            _startConsoleButton.Enabled = false;
            _openConsoleButton.Enabled = false;
            try
            {
                if (!string.Equals(package.SourceDescription, "application folder", StringComparison.Ordinal))
                    AddLog("Resolved local RacePulse from " + package.SourceDescription + ".", false, BridgeLogCategory.Server);

                var info = new ProcessStartInfo
                {
                    FileName = package.NodePath,
                    Arguments = "\"" + package.ServerPath + "\"",
                    WorkingDirectory = package.WorkingDirectory,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                info.EnvironmentVariables["NODE_ENV"] = "production";
                info.EnvironmentVariables["UV_THREADPOOL_SIZE"] = Math.Max(8, Environment.ProcessorCount).ToString(System.Globalization.CultureInfo.InvariantCulture);
                info.EnvironmentVariables["NODE_OPTIONS"] = "--max-old-space-size=4096";
                var dataDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RacePulseTimingStation", "data");
                Directory.CreateDirectory(dataDirectory);
                info.EnvironmentVariables["RACEPULSE_DATA_DIR"] = dataDirectory;
                info.EnvironmentVariables["RACEPULSE_BRIDGE_SPOOL_DIR"] = _bridge.GetSpoolDirectoryPath(_spoolDirectory);
                if (!string.IsNullOrWhiteSpace(bridgeKey))
                    info.EnvironmentVariables["RACEPULSE_BRIDGE_KEY"] = bridgeKey;
                if (!string.IsNullOrWhiteSpace(raceId))
                    info.EnvironmentVariables["RACEPULSE_BRIDGE_RACE_ID"] = raceId;

                _intentionalServerStop = false;
                _lastServerStartTick = Stopwatch.GetTimestamp();
                _runningConsoleBridgeKey = bridgeKey;
                _runningConsoleRaceId = raceId;
                var proc = new Process { StartInfo = info, EnableRaisingEvents = true };
                proc.OutputDataReceived += (sender, args) => { if (!string.IsNullOrWhiteSpace(args.Data)) HandleLocalServerOutput(args.Data, false); };
                proc.ErrorDataReceived += (sender, args) => { if (!string.IsNullOrWhiteSpace(args.Data)) HandleLocalServerOutput(args.Data, true); };
                proc.Exited += (sender, args) =>
                {
                    AddLog("Local RacePulse stopped.", false, BridgeLogCategory.Warning);
                    if (!_intentionalServerStop && !IsDisposed && !Disposing)
                    {
                        SafeUi(() => { _ = HandleUnexpectedServerExitAsync(proc); });
                    }
                };
                _localConsoleProcess = proc;
                proc.Start();
                try { proc.PriorityClass = ProcessPriorityClass.AboveNormal; } catch { }
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                AddLog("Starting local RacePulse at http://127.0.0.1:3000…", false, BridgeLogCategory.Server);

                for (var attempt = 0; attempt < 30; attempt++)
                {
                    if (IsDisposed || Disposing) return false;
                    if (_localConsoleProcess == null || _localConsoleProcess.HasExited)
                    {
                        AddLog("Local RacePulse exited before becoming healthy.", true);
                        return false;
                    }
                    var status = await GetLocalHealthStatusAsync();
                    if (IsDisposed || Disposing) return false;
                    if (status.Healthy)
                    {
                        _boundRaceLabel = string.IsNullOrWhiteSpace(status.BridgeRaceId) ? "Unbound" : status.BridgeRaceId;
                        AddLog("Local RacePulse is online at http://127.0.0.1:3000 (BridgeKeyLoaded=" + status.BridgeKeyLoaded + ", Race=" + _boundRaceLabel + ").", false, BridgeLogCategory.Server);
                        return true;
                    }
                    await Task.Delay(200);
                }

                AddLog("Local RacePulse process started; waiting for http://127.0.0.1:3000 to finish booting.", false, BridgeLogCategory.Warning);
                return true;
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    AddLog("Could not start local RacePulse: " + ex.Message, true);
                return false;
            }
            finally
            {
                if (!IsDisposed && !Disposing)
                {
                    _startConsoleButton.Enabled = true;
                    _openConsoleButton.Enabled = true;
                }
            }
        }

        private async Task HandleUnexpectedServerExitAsync(Process exitedProc)
        {
            if (_intentionalServerStop || IsDisposed || Disposing || _serverRestartPending) return;
            if (_localConsoleProcess != null && !ReferenceEquals(_localConsoleProcess, exitedProc) && !_localConsoleProcess.HasExited)
                return;

            var uptimeSec = (Stopwatch.GetTimestamp() - _lastServerStartTick) / (double)Stopwatch.Frequency;
            if (uptimeSec >= 60.0)
                _unexpectedServerExitCount = 0;

            _unexpectedServerExitCount += 1;
            if (_unexpectedServerExitCount > 5)
            {
                AddLog("Local RacePulse stopped repeatedly; automatic restart paused. Click Start local RacePulse to restart manually.", true, BridgeLogCategory.Error);
                return;
            }

            _serverRestartPending = true;
            try
            {
                AddLog("Local RacePulse stopped unexpectedly; restarting automatically (attempt " + _unexpectedServerExitCount + "/5)…", false, BridgeLogCategory.Warning);
                await Task.Delay(1500);
                if (_intentionalServerStop || IsDisposed || Disposing) return;
                await StartLocalConsoleAsync(false);
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    AddLog("Automatic RacePulse restart failed: " + ex.Message, true, BridgeLogCategory.Error);
            }
            finally
            {
                _serverRestartPending = false;
            }
        }

        private void StopLocalConsoleProcess()
        {
            _intentionalServerStop = true;
            if (_localConsoleProcess == null) return;
            try
            {
                if (!_localConsoleProcess.HasExited)
                {
                    try { _localConsoleProcess.StandardInput?.Close(); } catch { }
                    if (!_localConsoleProcess.WaitForExit(1500))
                        _localConsoleProcess.Kill();
                }
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    AddLog("Local console shutdown warning: " + ex.Message, false, BridgeLogCategory.Warning);
            }
            finally
            {
                try { _localConsoleProcess.Dispose(); } catch { }
                _localConsoleProcess = null;
            }
        }

        private async Task<LocalHealthStatus> GetLocalHealthStatusAsync()
        {
            try
            {
                using (var response = await HealthHttpClient.GetAsync("http://127.0.0.1:3000/api/health"))
                {
                    if (!response.IsSuccessStatusCode) return new LocalHealthStatus();
                    var body = await response.Content.ReadAsStringAsync();
                    if (body.IndexOf("racepulse-lan-hub", StringComparison.OrdinalIgnoreCase) < 0)
                        return new LocalHealthStatus();

                    var map = GetThreadJson().Deserialize<Dictionary<string, object>>(body);
                    var keyLoaded = map != null && map.ContainsKey("bridgeKeyLoaded") && Convert.ToBoolean(map["bridgeKeyLoaded"]);
                    var configured = map != null && map.ContainsKey("bridgeConfigured") && Convert.ToBoolean(map["bridgeConfigured"]);
                    var raceId = map != null && map.ContainsKey("bridgeRaceId") && map["bridgeRaceId"] != null ? map["bridgeRaceId"].ToString() : "";
                    return new LocalHealthStatus
                    {
                        Healthy = true,
                        BridgeKeyLoaded = keyLoaded,
                        BridgeConfigured = configured,
                        BridgeRaceId = raceId
                    };
                }
            }
            catch
            {
                return new LocalHealthStatus();
            }
        }

        private void HandleLocalServerOutput(string rawLine, bool isStderr)
        {
            var trimmed = (rawLine ?? string.Empty).Trim();
            if (string.IsNullOrEmpty(trimmed)) return;

            if (trimmed.StartsWith("{", StringComparison.Ordinal) && trimmed.EndsWith("}", StringComparison.Ordinal))
            {
                try
                {
                    var obj = GetThreadJson().Deserialize<Dictionary<string, object>>(trimmed);
                    if (obj != null)
                    {
                        object kindVal;
                        if (obj.TryGetValue("kind", out kindVal) && string.Equals(Convert.ToString(kindVal), "security_event", StringComparison.OrdinalIgnoreCase))
                        {
                            var ev = obj.ContainsKey("event") ? Convert.ToString(obj["event"]) : "security_event";
                            var code = obj.ContainsKey("code") ? Convert.ToString(obj["code"]) : "none";
                            var status = obj.ContainsKey("status") ? Convert.ToString(obj["status"]) : "";
                            var reqId = obj.ContainsKey("requestId") ? Convert.ToString(obj["requestId"]) : "";
                            AddLog("Server security alert: " + ev + " (HTTP " + status + ", code=" + code + ", req=" + reqId + ")", true, BridgeLogCategory.Error);
                            return;
                        }

                        if (obj.ContainsKey("path") && obj.ContainsKey("status"))
                        {
                            var path = Convert.ToString(obj["path"]);
                            var statusNum = Convert.ToInt32(obj["status"]);
                            if (string.Equals(path, "/api/health", StringComparison.OrdinalIgnoreCase) && statusNum == 200)
                                return;
                            if (statusNum >= 400)
                            {
                                var method = obj.ContainsKey("method") ? Convert.ToString(obj["method"]) : "HTTP";
                                var reqId = obj.ContainsKey("requestId") ? Convert.ToString(obj["requestId"]) : "";
                                var isWarn = statusNum == 409;
                                AddLog("Server " + method + " " + path + " -> HTTP " + statusNum + " (req=" + reqId + ")", !isWarn, isWarn ? BridgeLogCategory.Warning : BridgeLogCategory.Error);
                            }
                            return;
                        }
                    }
                }
                catch
                {
                    // Fall through to plain line logging if JSON parsing fails.
                }
            }

            AddLog(trimmed, isStderr, isStderr ? BridgeLogCategory.Error : BridgeLogCategory.Server);
        }

        private async Task OpenTimingConsoleAsync()
        {
            var started = await StartLocalConsoleAsync();
            if (!started) return;
            try
            {
                Process.Start(new ProcessStartInfo { FileName = "http://127.0.0.1:3000", UseShellExecute = true });
            }
            catch (Exception ex) { AddLog("Could not open browser: " + ex.Message, true); }
        }

        private void BridgeOnLogReceived(object sender, BridgeLogEventArgs args)
        {
            if (args.Category == BridgeLogCategory.Delivery)
            {
                var deliveredInMsg = ExtractFirstInt(args.Message, 1);
                System.Threading.Interlocked.Add(ref _totalDeliveredCount, deliveredInMsg);
            }
            AddLog(args.Message, args.IsError, args.Category, args.Antenna);
        }

        private static int ExtractFirstInt(string text, int fallback)
        {
            if (string.IsNullOrWhiteSpace(text)) return fallback;
            var digits = new string(text.SkipWhile(c => !char.IsDigit(c)).TakeWhile(char.IsDigit).ToArray());
            int value;
            return int.TryParse(digits, out value) && value > 0 ? value : fallback;
        }

        private void BridgeOnTagRead(object sender, TagReadEventArgs args)
        {
            System.Threading.Interlocked.Increment(ref _totalScansCount);
            _pendingAntennaIncrements.AddOrUpdate(args.Read.Antenna, 1, (key, existing) => existing + 1);
        }

        private void StopOrphanedLocalConsole(string nodePath)
        {
            var fullNodePath = Path.GetFullPath(nodePath);
            foreach (var proc in Process.GetProcessesByName("node"))
            {
                try
                {
                    if (proc.HasExited) continue;
                    var procPath = proc.MainModule != null ? proc.MainModule.FileName : null;
                    if (!string.IsNullOrEmpty(procPath) && string.Equals(Path.GetFullPath(procPath), fullNodePath, StringComparison.OrdinalIgnoreCase))
                    {
                        proc.Kill();
                        proc.WaitForExit(1500);
                        AddLog("Stopped previous local RacePulse instance on port 3000.", false);
                    }
                }
                catch
                {
                    // Ignore processes we cannot inspect or that already exited.
                }
                finally
                {
                    proc.Dispose();
                }
            }
        }

        private static bool IsLocalPortInUse(int port)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    var result = client.BeginConnect("127.0.0.1", port, null, null);
                    var connected = result.AsyncWaitHandle.WaitOne(250);
                    if (!connected) return false;
                    client.EndConnect(result);
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private void AddLog(string message, bool isError, BridgeLogCategory? category = null, int antenna = 0)
        {
            var resolvedCategory = category ?? (isError ? BridgeLogCategory.Error : BridgeLogCategory.System);
            if (resolvedCategory == BridgeLogCategory.Error)
                System.Threading.Interlocked.Increment(ref _totalErrorsCount);

            string tag;
            Color color;
            switch (resolvedCategory)
            {
                case BridgeLogCategory.Scan:
                    tag = antenna > 0 ? "[ANT" + antenna + " SCAN] " : "[SCAN]      ";
                    color = Color.FromArgb(92, 240, 178);
                    break;
                case BridgeLogCategory.Delivery:
                    tag = "[DELIVERED] ";
                    color = Color.FromArgb(134, 239, 172);
                    break;
                case BridgeLogCategory.Reader:
                    tag = "[READER]    ";
                    color = Color.FromArgb(147, 197, 253);
                    break;
                case BridgeLogCategory.Server:
                    tag = "[SERVER]    ";
                    color = Color.FromArgb(196, 204, 218);
                    break;
                case BridgeLogCategory.Warning:
                    tag = "[WARNING]   ";
                    color = Color.FromArgb(255, 224, 130);
                    break;
                case BridgeLogCategory.Error:
                    tag = "[ERROR]     ";
                    color = Color.FromArgb(255, 140, 134);
                    break;
                default:
                    tag = "[SYSTEM]    ";
                    color = Color.FromArgb(218, 218, 226);
                    break;
            }

            var queuedCount = Volatile.Read(ref _pendingLogCount);
            if (resolvedCategory == BridgeLogCategory.Scan && queuedCount >= ScanLogBurstThrottleThreshold)
            {
                Interlocked.Increment(ref _suppressedScanLogsCount);
                return;
            }
            if (queuedCount >= MaxPendingLogEntries)
            {
                return;
            }

            Interlocked.Increment(ref _pendingLogCount);
            _pendingLogEntries.Enqueue(new LogEntry
            {
                Text = "[" + DateTime.Now.ToString("HH:mm:ss.fff") + "] " + tag + message,
                Color = color,
                IsErrorOrWarning = resolvedCategory == BridgeLogCategory.Error || resolvedCategory == BridgeLogCategory.Warning
            });
        }

        private void SafeSetClipboardText(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            try
            {
                Clipboard.SetText(text);
            }
            catch (ExternalException ex)
            {
                AddLog("Could not copy to clipboard (clipboard busy): " + ex.Message, false, BridgeLogCategory.Warning);
            }
        }

        private void CopySelectedLogs()
        {
            var selected = _logs.SelectedText;
            if (!string.IsNullOrEmpty(selected))
                SafeSetClipboardText(selected);
            else
                CopyAllLogs();
        }

        private void CopyAllLogs()
        {
            if (_allLogLines.Count > 0)
                SafeSetClipboardText(string.Join(Environment.NewLine, _allLogLines));
        }

        private void CopyErrorLogs()
        {
            if (_errorLogLines.Count > 0)
                SafeSetClipboardText(string.Join(Environment.NewLine, _errorLogLines));
            else
                MessageBox.Show(this, "No errors or warnings have been recorded in this session.", "Copy Errors", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        private void ClearLogView()
        {
            _logs.Clear();
            _allLogLines.Clear();
            _errorLogLines.Clear();
            Interlocked.Exchange(ref _totalErrorsCount, 0);
            UpdateQueueButtons(_bridge.PendingCount, _bridge.DeadLetterCount);
            UpdateCountersLabel();
        }

        private void UpdateCountersLabel()
        {
            var scans = Volatile.Read(ref _totalScansCount);
            var delivered = Volatile.Read(ref _totalDeliveredCount);
            var errors = Volatile.Read(ref _totalErrorsCount);
            var queued = _bridge.PendingCount;
            var nextText = "Scans: " + scans + " | Delivered: " + delivered + " | Queued: " + queued + " | Errors: " + errors + " | Race: " + _boundRaceLabel;
            if (!string.Equals(_lastCountersText, nextText, StringComparison.Ordinal))
            {
                _lastCountersText = nextText;
                _countersLabel.Text = nextText;
            }
        }

        private async Task PollLocalHealthBadgeAsync()
        {
            if (_healthPollInFlight || IsDisposed || Disposing) return;
            _healthPollInFlight = true;
            try
            {
                var status = await GetLocalHealthStatusAsync();
                if (!IsDisposed && !Disposing)
                {
                    if (status.Healthy)
                        _boundRaceLabel = string.IsNullOrWhiteSpace(status.BridgeRaceId) ? "Unbound" : status.BridgeRaceId;
                    else
                        _boundRaceLabel = string.IsNullOrWhiteSpace(_raceId.Text) ? "Server Off" : _raceId.Text.Trim();
                }
            }
            catch
            {
                // Ignore transient poll errors.
            }
            finally
            {
                _healthPollInFlight = false;
            }
        }

        private void FlushPendingUiUpdates()
        {
            if (IsDisposed || Disposing) return;

            foreach (var antenna in _pendingAntennaIncrements.Keys.ToArray())
            {
                int delta;
                if (!_pendingAntennaIncrements.TryRemove(antenna, out delta) || delta <= 0) continue;
                _antennaReadCounts[antenna] = (_antennaReadCounts.ContainsKey(antenna) ? _antennaReadCounts[antenna] : 0) + delta;
                Label card;
                if (_antennaStatus.TryGetValue(antenna, out card))
                {
                    card.Text = "ANT" + antenna + "\r\n" + _antennaReadCounts[antenna] + " read(s)";
                    card.BackColor = Color.FromArgb(17, 78, 56);
                    card.ForeColor = Color.FromArgb(92, 240, 178);
                }
            }

            var suppressed = Interlocked.Exchange(ref _suppressedScanLogsCount, 0);
            if (!_pendingLogEntries.IsEmpty || suppressed > 0)
            {
                var shouldAutoScroll = _logs.SelectionLength == 0;
                var repaintSuspended = false;
                try
                {
                    if (_logs.IsHandleCreated)
                    {
                        SendMessage(_logs.Handle, WM_SETREDRAW, IntPtr.Zero, IntPtr.Zero);
                        repaintSuspended = true;
                    }

                    var added = 0;
                    LogEntry entry;
                    while (added < 150 && _pendingLogEntries.TryDequeue(out entry))
                    {
                        Interlocked.Decrement(ref _pendingLogCount);
                        AppendLogEntryToBox(entry);
                        added += 1;
                    }

                    if (suppressed > 0)
                    {
                        AppendLogEntryToBox(new LogEntry
                        {
                            Text = "[" + DateTime.Now.ToString("HH:mm:ss.fff") + "] [WARNING]   Suppressed " + suppressed + " verbose scan log line(s) during burst (all scans still counted & delivered).",
                            Color = Color.FromArgb(255, 224, 130),
                            IsErrorOrWarning = true
                        });
                    }

                    var lineCount = _logs.IsHandleCreated
                        ? (int)SendMessage(_logs.Handle, EM_GETLINECOUNT, IntPtr.Zero, IntPtr.Zero)
                        : _logs.Lines.Length;
                    if (lineCount > 520)
                    {
                        var removeLines = lineCount - 450;
                        var cutIndex = _logs.GetFirstCharIndexFromLine(removeLines);
                        if (cutIndex > 0)
                        {
                            _logs.ReadOnly = false;
                            _logs.Select(0, cutIndex);
                            _logs.SelectedText = string.Empty;
                            _logs.ReadOnly = true;
                        }
                    }

                    if (shouldAutoScroll)
                    {
                        _logs.SelectionStart = _logs.TextLength;
                        _logs.ScrollToCaret();
                    }
                }
                finally
                {
                    if (repaintSuspended && _logs.IsHandleCreated)
                    {
                        SendMessage(_logs.Handle, WM_SETREDRAW, new IntPtr(1), IntPtr.Zero);
                        _logs.Invalidate();
                    }
                }
            }

            _healthPollTickCounter += 1;
            if (_healthPollTickCounter >= 30)
            {
                _healthPollTickCounter = 0;
                var _ = PollLocalHealthBadgeAsync();
            }

            UpdateQueueButtons(_bridge.PendingCount, _bridge.DeadLetterCount);
            UpdateCountersLabel();
        }

        private void AppendLogEntryToBox(LogEntry entry)
        {
            _allLogLines.Enqueue(entry.Text);
            while (_allLogLines.Count > 500) _allLogLines.Dequeue();
            if (entry.IsErrorOrWarning)
            {
                _errorLogLines.Enqueue(entry.Text);
                while (_errorLogLines.Count > 200) _errorLogLines.Dequeue();
            }

            _logs.SelectionStart = _logs.TextLength;
            _logs.SelectionLength = 0;
            _logs.SelectionColor = entry.Color;
            _logs.AppendText((_logs.TextLength > 0 ? Environment.NewLine : "") + entry.Text);
        }

        private void SafeUi(Action action)
        {
            if (IsDisposed || Disposing) return;
            try
            {
                if (InvokeRequired) BeginInvoke(action);
                else action();
            }
            catch (InvalidOperationException) { }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            _intentionalServerStop = true;
            if (_flushSpoolKeepCts != null)
            {
                try { _flushSpoolKeepCts.Cancel(); } catch { }
            }
            _uiRefreshTimer.Stop();
            _uiRefreshTimer.Dispose();
            _bridge.LogReceived -= BridgeOnLogReceived;
            _bridge.TagRead -= BridgeOnTagRead;
            _bridge.HealthChanged -= BridgeOnHealthChanged;
            _toolTip.Dispose();
            try { _bridge.Dispose(); } catch { }
            StopLocalConsoleProcess();
            base.OnFormClosing(e);
        }
    }
}
