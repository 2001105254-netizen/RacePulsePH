using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using RacePulseRfidBridge;

namespace RacePulseTimingStation
{
    internal sealed class MainForm : Form
    {
        private const int MaxCircularLogLines = 250;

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

        private sealed class CircularLogItem
        {
            public string Text;
            public bool IsErrorOrWarning;
        }

        private sealed class RecentDetectionRow
        {
            public string TimeText;
            public string EpcText;
            public string ZoneText;
            public string StatusText;
        }

        private static readonly HttpClient HealthHttpClient = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromMilliseconds(1500) };

        private readonly RfidBridgeService _bridge = new RfidBridgeService();
        private readonly StationAudioEngine _audio = new StationAudioEngine();
        private readonly System.Windows.Forms.Timer _uiRefreshTimer = new System.Windows.Forms.Timer();
        private readonly ToolTip _toolTip = new ToolTip();

        // Lock-free telemetry counters & circular buffers (100ms snapshot paint, zero UI marshaling lag)
        private readonly int[] _antennaScanCounts = new int[9];
        private readonly int[] _antennaLastRssi = new int[9];
        private readonly long[] _antennaLastHitTicks = new long[9];
        private readonly object _logRingLock = new object();
        private readonly CircularLogItem[] _logRing = new CircularLogItem[MaxCircularLogLines];
        private int _logRingHead;
        private int _logRingCount;
        private long _logRingVersion;
        private long _renderedLogVersion = -1;

        private readonly object _recentLock = new object();
        private readonly RecentDetectionRow[] _recentRows = new RecentDetectionRow[5];
        private int _recentHead;
        private int _recentCount;
        private long _recentVersion;
        private long _renderedRecentVersion = -1;

        // Test Chip calibration live tracking
        private readonly object _testCalLock = new object();
        private readonly Dictionary<string, int> _scanStrongestRssi = new Dictionary<string, int>(StringComparer.Ordinal);
        private bool _capturingStrongestChip;
        private long _captureStrongestEndTick;
        private int _lastLeftRssi;
        private int _lastRightRssi;
        private long _lastPreSeqTick;
        private long _lastMatSeqTick;
        private long _lastPostSeqTick;

        // Top Bar Controls
        private readonly Panel _modeAccentBar = new BufferedPanel();
        private readonly Label _roleSubtitle = new Label();
        private readonly Button _readerHealthPill = new Button();
        private readonly Button _hubHealthPill = new Button();
        private readonly Button _backupHealthPill = new Button();
        private readonly Button _crossingWindowBtn = new Button();
        private readonly Button _modeStandbyBtn = new Button();
        private readonly Button _modeTestBtn = new Button();
        private readonly Button _modeLiveBtn = new Button();

        // Navigation Rail & Content Stack
        private readonly Button _navHomeBtn = new Button();
        private readonly Button _navTestBtn = new Button();
        private readonly Button _navBackupsBtn = new Button();
        private readonly Button _navSettingsBtn = new Button();
        private readonly Panel _pageHost = new BufferedPanel();
        private Panel _homePage;
        private Panel _testChipPage;
        private Panel _backupsPage;
        private Panel _settingsPage;
        private int _activeNavIndex;

        // Home View Controls
        private readonly Label _raceNameLabel = new Label();
        private readonly Label _raceStatusPill = new Label();
        private readonly Button _raceDetailsToggleBtn = new Button();
        private readonly Panel _raceDetailsDrawer = new BufferedPanel();
        private readonly Label _raceCheckpointLabel = new Label();
        private readonly Label _raceWavesLabel = new Label();
        private readonly Label _raceCountsLabel = new Label();
        private readonly LinkLabel _raceIdCopyLink = new LinkLabel();
        private readonly Button _openConsoleHomeBtn = new Button();
        private readonly ChuteMapControl _chuteMap = new ChuteMapControl();
        private readonly Label _safetyHeadline = new Label();
        private readonly Label _safetySubtext = new Label();
        private readonly ListView _recentDetectionsList = new ListView();
        private bool _raceDetailsExpanded;

        // Test Chip View Controls
        private readonly Label _lockedChipLabel = new Label();
        private readonly Button _lockStrongestBtn = new Button();
        private readonly Button _clearLockedChipBtn = new Button();
        private readonly CheckBox _audioEnabledCheck = new CheckBox();
        private readonly Label _audioVolumeValueLabel = new Label();
        private int _audioVolumePct = 65;
        private readonly Label _balanceVerdictLabel = new Label();
        private readonly Label _sequenceCheckLabel = new Label();
        private readonly Label[] _testZoneRssiLabels = new Label[9];
        private readonly Button[] _testZoneSoloBtns = new Button[9];
        private readonly Button[] _testZoneMuteBtns = new Button[9];

        // Backups View Controls
        private readonly Label _spoolCardMetric = new Label();
        private readonly Label _archiveCardMetric = new Label();
        private readonly Label _serverWalCardMetric = new Label();
        private readonly Label _usbCardMetric = new Label();
        private readonly TextBox _usbFolderInput = new TextBox();
        private readonly Button _flushSpoolKeepBtn = new Button();
        private readonly Button _replayDeadLetterBtn = new Button();
        private readonly Button _resetQueueBtn = new Button();
        private readonly Button _clearDedupeBtn = new Button();

        // Settings View Controls (Direct Access, No PIN)
        private readonly ComboBox _resourceModeCombo = new ComboBox();
        private readonly CheckBox _autoCoreCheck = new CheckBox();
        private readonly CheckBox _autoMemoryCheck = new CheckBox();
        private readonly ComboBox _maxMemoryCapCombo = new ComboBox();
        private readonly Label _resourceTelemetryLabel = new Label();
        private readonly TextBox _readerIp = new TextBox();
        private readonly NumericUpDown _readerPort = new NumericUpDown();
        private readonly ComboBox _stationProfile = new ComboBox();
        private readonly CheckedListBox _antennas = new CheckedListBox();
        private readonly NumericUpDown _txPowerInput = new NumericUpDown();
        private readonly NumericUpDown _dedupe = new NumericUpDown();
        private readonly CheckBox _dedupeAcrossAntennas = new CheckBox();
        private readonly TextBox _endpoint = new TextBox();
        private readonly TextBox _raceId = new TextBox();
        private readonly TextBox _bridgeKeyBox = new TextBox();
        private readonly Button _toggleKeyBtn = new Button();
        private readonly Button _testReaderBtn = new Button();
        private readonly Button _startHubBtn = new Button();
        private readonly Label _serverProcessStatsLabel = new Label();
        private readonly CheckBox _errorsOnlyLogCheck = new CheckBox();
        private readonly TextBox _settingsLogBox = new TextBox();

        // Runtime State
        private CrossingWindowDialog _crossingDialog;
        private Process _localConsoleProcess;
        private string _spoolDirectory = "";
        private string _runningConsoleBridgeKey = "";
        private string _runningConsoleRaceId = "";
        private RaceSummaryState _raceSummary = new RaceSummaryState();
        private string _lastKnownBoundRaceId = "";
        private volatile bool _intentionalServerStop;
        private bool _serverRestartPending;
        private int _unexpectedServerExitCount;
        private long _lastServerStartTick;
        private bool _applyingConfig;
        private bool _resettingQueue;
        private bool _flushingSpoolKeep;
        private CancellationTokenSource _flushSpoolKeepCts;
        private bool _healthPollInFlight;
        private int _healthPollTicks;
        private long _totalDeliveredCount;
        private long _totalErrorsCount;
        private BridgeHealthState _lastBridgeHealth = BridgeHealthState.Stopped;
        private string _lastBridgeHealthDetail = "Not connected";
        private bool _crossingWindowEnabled;
        private int _crossingWindowMs = 300;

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
            MinimumSize = new Size(1020, 700);
            Size = new Size(1200, 800);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = StationTheme.CanvasBg;
            ForeColor = StationTheme.TextPrimary;
            Font = StationTheme.FontBody;
            DoubleBuffered = true;

            try
            {
                using (var iconStream = typeof(MainForm).Assembly.GetManifestResourceStream("RacePulseTimingStation.AppIcon.ico"))
                {
                    if (iconStream != null)
                    {
                        Icon = new Icon(iconStream);
                    }
                    else
                    {
                        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                    }
                }
            }
            catch
            {
                // Keep default icon if resource loading fails on host
            }

            BuildShell();
            LoadSettings();

            _bridge.LogReceived += BridgeOnLogReceived;
            _bridge.TagRead += BridgeOnTagRead;
            _bridge.HealthChanged += BridgeOnHealthChanged;
            _bridge.TestChipRead += BridgeOnTestChipRead;
            _bridge.OperatingModeChanged += (s, m) => SafeUi(() => RefreshModeControls(m));

            _uiRefreshTimer.Interval = 100;
            _uiRefreshTimer.Tick += (s, e) => OnUiRefreshTick();
            _uiRefreshTimer.Start();

            SelectNavPage(0);
            RefreshModeControls(BridgeOperatingMode.Standby);
            Shown += async (s, e) =>
            {
                await RefreshQueueCountsOnStartupAsync();
                await PollRaceSummaryAsync();
            };
            AddLog("Timing Station ready. Select Test Chip to check antennas or Live Race to begin.", false);
        }

        private void BuildShell()
        {
            // 1. Top persistent header
            var header = new BufferedPanel
            {
                Dock = DockStyle.Top,
                Height = 66,
                BackColor = StationTheme.HeaderBg,
                Padding = new Padding(16, 10, 16, 10)
            };

            var brandWrap = new FlowLayoutPanel
            {
                Dock = DockStyle.Left,
                AutoSize = true,
                WrapContents = false,
                FlowDirection = FlowDirection.LeftToRight
            };
            var mark = new PictureBox { Width = 38, Height = 38, SizeMode = PictureBoxSizeMode.Zoom, Margin = new Padding(0, 4, 10, 0) };
            using (var stream = typeof(MainForm).Assembly.GetManifestResourceStream("RacePulseTimingStation.RacePulseMark.png"))
            {
                if (stream != null)
                {
                    using (var img = Image.FromStream(stream)) mark.Image = new Bitmap(img);
                }
            }
            mark.Disposed += (s, e) => mark.Image?.Dispose();

            var brandTextPanel = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Margin = new Padding(0, 2, 16, 0) };
            var appTitle = new Label { Text = "RacePulse Station", AutoSize = true, Font = StationTheme.FontHeading, ForeColor = StationTheme.TextPrimary };
            _roleSubtitle.Text = "Finish Line Station";
            _roleSubtitle.AutoSize = true;
            _roleSubtitle.Font = StationTheme.FontCaption;
            _roleSubtitle.ForeColor = StationTheme.TextSecondary;
            brandTextPanel.Controls.Add(appTitle);
            brandTextPanel.Controls.Add(_roleSubtitle);
            brandWrap.Controls.Add(mark);
            brandWrap.Controls.Add(brandTextPanel);

            // Center traffic-light health pills
            var healthStrip = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.LeftToRight,
                WrapContents = false,
                Padding = new Padding(8, 6, 8, 0)
            };
            ConfigureHealthPill(_readerHealthPill, "Reader: Standby", StationTheme.StandbySlateBg, StationTheme.StandbySlateText);
            _readerHealthPill.Click += (s, e) => ShowHealthHelp("Timing Reader", DescribeReaderFix());
            ConfigureHealthPill(_hubHealthPill, "Local Hub: Checking", StationTheme.StandbySlateBg, StationTheme.StandbySlateText);
            _hubHealthPill.Click += async (s, e) =>
            {
                if (!_raceSummary.Online) await StartLocalConsoleAsync(false);
                else ShowHealthHelp("Local RacePulse Hub", "Local Hub is online and ready to receive scans on this computer.");
            };
            ConfigureHealthPill(_backupHealthPill, "Backups: Safe", StationTheme.ReadyGreenBg, StationTheme.ReadyGreenText);
            _backupHealthPill.Click += (s, e) => SelectNavPage(2);
            healthStrip.Controls.Add(_readerHealthPill);
            healthStrip.Controls.Add(_hubHealthPill);
            healthStrip.Controls.Add(_backupHealthPill);

            // Right: Crossing Window Button + 3-Way Mode Switcher
            var rightWrap = new FlowLayoutPanel
            {
                Dock = DockStyle.Right,
                AutoSize = true,
                WrapContents = false,
                FlowDirection = FlowDirection.LeftToRight,
                Padding = new Padding(0, 5, 0, 0)
            };
            ConfigureModeButton(_crossingWindowBtn, "Crossing Window: OFF", StationTheme.NeutralBtn);
            _crossingWindowBtn.Margin = new Padding(0, 0, 12, 0);
            _crossingWindowBtn.Click += (s, e) => OpenCrossingWindowInspector();

            ConfigureModeButton(_modeStandbyBtn, "Standby", StationTheme.StandbySlateBg);
            _modeStandbyBtn.Click += async (s, e) => await SwitchOperatingModeAsync(BridgeOperatingMode.Standby);
            ConfigureModeButton(_modeTestBtn, "Test Chip", StationTheme.NeutralBtn);
            _modeTestBtn.Click += async (s, e) => await SwitchOperatingModeAsync(BridgeOperatingMode.AlignmentTest);
            ConfigureModeButton(_modeLiveBtn, "Live Race", StationTheme.NeutralBtn);
            _modeLiveBtn.Click += async (s, e) => await SwitchOperatingModeAsync(BridgeOperatingMode.ArmedCapture);

            rightWrap.Controls.Add(_crossingWindowBtn);
            rightWrap.Controls.Add(_modeStandbyBtn);
            rightWrap.Controls.Add(_modeTestBtn);
            rightWrap.Controls.Add(_modeLiveBtn);

            header.Controls.Add(healthStrip);
            header.Controls.Add(rightWrap);
            header.Controls.Add(brandWrap);

            // 2. 4px Mode Color Band (visible from 3m away)
            _modeAccentBar.Dock = DockStyle.Top;
            _modeAccentBar.Height = 4;
            _modeAccentBar.BackColor = StationTheme.StandbySlate;

            // 3. Body: Left Nav Rail + Page Host
            var body = new BufferedPanel { Dock = DockStyle.Fill, BackColor = StationTheme.CanvasBg };

            var navRail = new BufferedPanel
            {
                Dock = DockStyle.Left,
                Width = 190,
                BackColor = StationTheme.NavRailBg,
                Padding = new Padding(12, 18, 12, 16)
            };
            var navStack = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.TopDown,
                WrapContents = false
            };
            ConfigureNavButton(_navHomeBtn, "Home", 0);
            ConfigureNavButton(_navTestBtn, "Test Chip", 1);
            ConfigureNavButton(_navBackupsBtn, "Backups", 2);
            ConfigureNavButton(_navSettingsBtn, "Settings", 3);

            var navHelp = new Label
            {
                Text = "Switch modes from the top bar anytime. Engineering controls stay neatly inside Settings.",
                Width = 162,
                AutoSize = true,
                MaximumSize = new Size(162, 0),
                Font = StationTheme.FontCaption,
                ForeColor = StationTheme.TextMuted,
                Margin = new Padding(4, 24, 0, 0)
            };

            navStack.Controls.Add(_navHomeBtn);
            navStack.Controls.Add(_navTestBtn);
            navStack.Controls.Add(_navBackupsBtn);
            navStack.Controls.Add(_navSettingsBtn);
            navStack.Controls.Add(navHelp);
            navRail.Controls.Add(navStack);

            _pageHost.Dock = DockStyle.Fill;
            _pageHost.Padding = new Padding(20, 16, 20, 16);
            _pageHost.BackColor = StationTheme.CanvasBg;

            _homePage = BuildHomePage();
            _testChipPage = BuildTestChipPage();
            _backupsPage = BuildBackupsPage();
            _settingsPage = BuildSettingsPage();

            _pageHost.Controls.Add(_homePage);
            _pageHost.Controls.Add(_testChipPage);
            _pageHost.Controls.Add(_backupsPage);
            _pageHost.Controls.Add(_settingsPage);

            body.Controls.Add(_pageHost);
            body.Controls.Add(navRail);

            Controls.Add(body);
            Controls.Add(_modeAccentBar);
            Controls.Add(header);
        }

        private Panel BuildHomePage()
        {
            var page = new BufferedPanel { Dock = DockStyle.Fill, AutoScroll = true, BackColor = StationTheme.CanvasBg };
            var stack = new TableLayoutPanel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                ColumnCount = 1,
                RowCount = 4
            };
            stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            // Card 1: Active Event Card (Rich Race Name + Expandable Details)
            var raceCard = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            var raceLayout = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 3 };
            raceLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            raceLayout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            var topLabel = StationTheme.CreateCaption("ACTIVE RACE", StationTheme.TextMuted);
            raceLayout.Controls.Add(topLabel, 0, 0);

            _openConsoleHomeBtn.Text = "Open Timing Console";
            ConfigureButtonInline(_openConsoleHomeBtn, StationTheme.BrandRed, StationTheme.TextPrimary, 36);
            _openConsoleHomeBtn.Click += async (s, e) => await OpenTimingConsoleAsync();
            raceLayout.Controls.Add(_openConsoleHomeBtn, 1, 0);
            raceLayout.SetRowSpan(_openConsoleHomeBtn, 2);

            var titleRow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true, Margin = new Padding(0, 2, 0, 6) };
            _raceNameLabel.Text = "Waiting for race in Timing Console";
            _raceNameLabel.AutoSize = true;
            _raceNameLabel.Font = StationTheme.FontDisplay;
            _raceNameLabel.ForeColor = StationTheme.TextPrimary;
            _raceNameLabel.Margin = new Padding(0, 0, 12, 0);

            _raceStatusPill.Text = "NO RACE SELECTED";
            _raceStatusPill.AutoSize = true;
            _raceStatusPill.Padding = new Padding(10, 4, 10, 4);
            _raceStatusPill.Font = StationTheme.FontCaptionBold;
            _raceStatusPill.BackColor = StationTheme.StandbySlateBg;
            _raceStatusPill.ForeColor = StationTheme.StandbySlateText;
            _raceStatusPill.Margin = new Padding(0, 6, 10, 0);

            _raceDetailsToggleBtn.Text = "More details";
            ConfigureButtonInline(_raceDetailsToggleBtn, StationTheme.NeutralBtn, StationTheme.TextPrimary, 28);
            _raceDetailsToggleBtn.Margin = new Padding(0, 4, 0, 0);
            _raceDetailsToggleBtn.Click += (s, e) =>
            {
                _raceDetailsExpanded = !_raceDetailsExpanded;
                _raceDetailsDrawer.Visible = _raceDetailsExpanded;
                _raceDetailsToggleBtn.Text = _raceDetailsExpanded ? "Hide details" : "More details";
            };

            titleRow.Controls.Add(_raceNameLabel);
            titleRow.Controls.Add(_raceStatusPill);
            titleRow.Controls.Add(_raceDetailsToggleBtn);
            raceLayout.Controls.Add(titleRow, 0, 1);

            _raceDetailsDrawer.Dock = DockStyle.Top;
            _raceDetailsDrawer.AutoSize = true;
            _raceDetailsDrawer.Visible = false;
            _raceDetailsDrawer.BackColor = StationTheme.CardInsetBg;
            _raceDetailsDrawer.Padding = new Padding(12, 10, 12, 10);
            _raceDetailsDrawer.Margin = new Padding(0, 8, 0, 0);
            var drawerStack = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            _raceCheckpointLabel.AutoSize = true;
            _raceCheckpointLabel.ForeColor = StationTheme.TextPrimary;
            _raceCheckpointLabel.Text = "Checkpoint: Open Timing Console to bind this station";
            _raceWavesLabel.AutoSize = true;
            _raceWavesLabel.ForeColor = StationTheme.TextSecondary;
            _raceWavesLabel.Text = "Wave Clocks: No live waves yet";
            _raceCountsLabel.AutoSize = true;
            _raceCountsLabel.ForeColor = StationTheme.TextSecondary;
            _raceCountsLabel.Text = "Runners: Waiting for sync";
            _raceIdCopyLink.AutoSize = true;
            _raceIdCopyLink.LinkColor = StationTheme.TestBlueText;
            _raceIdCopyLink.ActiveLinkColor = StationTheme.TextPrimary;
            _raceIdCopyLink.Text = "Internal ID: none";
            _raceIdCopyLink.Click += (s, e) =>
            {
                if (!string.IsNullOrWhiteSpace(_raceSummary.RaceId))
                {
                    SafeSetClipboardText(_raceSummary.RaceId);
                    AddLog("Copied internal Race ID: " + _raceSummary.RaceId, false);
                }
            };
            drawerStack.Controls.Add(_raceCheckpointLabel);
            drawerStack.Controls.Add(_raceWavesLabel);
            drawerStack.Controls.Add(_raceCountsLabel);
            drawerStack.Controls.Add(_raceIdCopyLink);
            _raceDetailsDrawer.Controls.Add(drawerStack);
            raceLayout.Controls.Add(_raceDetailsDrawer, 0, 2);
            raceLayout.SetColumnSpan(_raceDetailsDrawer, 2);
            raceCard.Controls.Add(raceLayout);

            // Card 2: Physical Chute Zone Health Map
            var chuteCard = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            var chuteStack = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1, RowCount = 2 };
            chuteStack.Controls.Add(StationTheme.CreateHeading("Chute Zone Health (Hover any zone for signal details)"), 0, 0);
            _chuteMap.Dock = DockStyle.Top;
            chuteStack.Controls.Add(_chuteMap, 0, 1);
            chuteCard.Controls.Add(chuteStack);

            // Card 3: Plain-Language Saving & Backup Assurance
            var safetyCard = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            var safetyLayout = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 2 };
            safetyLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            safetyLayout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            _safetyHeadline.Text = "All scans saved safely. Nothing waiting.";
            _safetyHeadline.AutoSize = true;
            _safetyHeadline.Font = StationTheme.FontHeading;
            _safetyHeadline.ForeColor = StationTheme.ReadyGreenText;
            _safetySubtext.Text = "Daily backup file active · USB auto-mirror optional in Backups";
            _safetySubtext.AutoSize = true;
            _safetySubtext.ForeColor = StationTheme.TextSecondary;
            var seeBackupsBtn = StationTheme.CreateButton("View Backups", StationTheme.NeutralBtn, null, 32);
            seeBackupsBtn.Click += (s, e) => SelectNavPage(2);
            safetyLayout.Controls.Add(_safetyHeadline, 0, 0);
            safetyLayout.Controls.Add(_safetySubtext, 0, 1);
            safetyLayout.Controls.Add(seeBackupsBtn, 1, 0);
            safetyLayout.SetRowSpan(seeBackupsBtn, 2);
            safetyCard.Controls.Add(safetyLayout);

            // Card 4: Recent Verified Detections (Clean 5-row ticker)
            var recentCard = new RoundedCardPanel { Dock = DockStyle.Top, Height = 200, Margin = new Padding(0, 0, 0, 8) };
            var recentLayout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 2 };
            recentLayout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            recentLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            recentLayout.Controls.Add(StationTheme.CreateHeading("Recent Verified Detections"), 0, 0);
            _recentDetectionsList.Dock = DockStyle.Fill;
            _recentDetectionsList.View = View.Details;
            _recentDetectionsList.HeaderStyle = ColumnHeaderStyle.Nonclickable;
            StationTheme.ConfigureDarkListView(_recentDetectionsList);
            _recentDetectionsList.Columns.Add("Time", 130);
            _recentDetectionsList.Columns.Add("Tag / EPC", 240);
            _recentDetectionsList.Columns.Add("Chute Zone", 240);
            _recentDetectionsList.Columns.Add("Status", 140);
            recentLayout.Controls.Add(_recentDetectionsList, 0, 1);
            recentCard.Controls.Add(recentLayout);

            stack.Controls.Add(raceCard, 0, 0);
            stack.Controls.Add(chuteCard, 0, 1);
            stack.Controls.Add(safetyCard, 0, 2);
            stack.Controls.Add(recentCard, 0, 3);
            page.Controls.Add(stack);
            return page;
        }

        private Panel BuildTestChipPage()
        {
            var page = new BufferedPanel { Dock = DockStyle.Fill, AutoScroll = true, BackColor = StationTheme.CanvasBg };
            var stack = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1, RowCount = 3 };
            stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            // Step 1: Lock Test Chip
            var step1 = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            var s1Flow = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            s1Flow.Controls.Add(StationTheme.CreateHeading("Step 1: Lock One Test Chip (Never Enters Race Results)"));
            s1Flow.Controls.Add(StationTheme.CreateCaption("Hold your designated test chip near any mat or beam, then press Lock. It stays isolated from official timing and unknown-chip lists."));
            var lockRow = new FlowLayoutPanel { AutoSize = true, WrapContents = true, Margin = new Padding(0, 6, 0, 0) };
            _lockStrongestBtn.Text = "Scan & Lock Strongest Chip";
            ConfigureButtonInline(_lockStrongestBtn, StationTheme.TestBlue, StationTheme.TextPrimary, 34);
            _lockStrongestBtn.Click += async (s, e) => await CaptureAndLockStrongestChipAsync();
            _clearLockedChipBtn.Text = "Clear Lock";
            ConfigureButtonInline(_clearLockedChipBtn, StationTheme.NeutralBtn, StationTheme.TextPrimary, 34);
            _clearLockedChipBtn.Click += (s, e) =>
            {
                _bridge.SetLockedTestChip("");
                SaveSettings(ReadConfig());
                RefreshLockedChipUi();
            };
            _lockedChipLabel.Text = "No test chip locked yet";
            _lockedChipLabel.AutoSize = true;
            _lockedChipLabel.Padding = new Padding(10, 6, 10, 6);
            _lockedChipLabel.BackColor = StationTheme.CardInsetBg;
            _lockedChipLabel.ForeColor = StationTheme.TestBlueText;
            _lockedChipLabel.Font = StationTheme.FontBodyBold;
            _lockedChipLabel.Margin = new Padding(6, 2, 0, 0);
            lockRow.Controls.Add(_lockStrongestBtn);
            lockRow.Controls.Add(_clearLockedChipBtn);
            lockRow.Controls.Add(_lockedChipLabel);
            s1Flow.Controls.Add(lockRow);
            step1.Controls.Add(s1Flow);

            // Step 2: Walk the Chute (NAudio Stereo Synthesizer)
            var step2 = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            var s2Layout = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1, RowCount = 3 };
            s2Layout.Controls.Add(StationTheme.CreateHeading("Step 2: Walk the Chute with Per-Zone Stereo Beeps (NAudio)"), 0, 0);

            var audioCtrlRow = new FlowLayoutPanel { AutoSize = true, WrapContents = true, Margin = new Padding(0, 2, 0, 8) };
            _audioEnabledCheck.Text = "Stereo Beeps Active (Geiger speed scales with signal strength)";
            _audioEnabledCheck.UseMnemonic = false;
            _audioEnabledCheck.Checked = true;
            _audioEnabledCheck.AutoSize = true;
            _audioEnabledCheck.ForeColor = StationTheme.TextPrimary;
            _audioEnabledCheck.Margin = new Padding(0, 7, 16, 0);
            _audioEnabledCheck.CheckedChanged += (s, e) => _audio.AudioEnabled = _audioEnabledCheck.Checked;
            var volLabel = new Label { Text = "Volume:", AutoSize = true, ForeColor = StationTheme.TextSecondary, Margin = new Padding(0, 7, 6, 0) };
            var volDownBtn = StationTheme.CreateButton("-", StationTheme.NeutralBtn, null, 28);
            volDownBtn.MinimumSize = new Size(34, 28);
            volDownBtn.Margin = new Padding(0, 2, 4, 0);
            _audioVolumeValueLabel.Text = "65%";
            _audioVolumeValueLabel.AutoSize = true;
            _audioVolumeValueLabel.Font = StationTheme.FontBodyBold;
            _audioVolumeValueLabel.ForeColor = StationTheme.TextPrimary;
            _audioVolumeValueLabel.Margin = new Padding(2, 7, 6, 0);
            var volUpBtn = StationTheme.CreateButton("+", StationTheme.NeutralBtn, null, 28);
            volUpBtn.MinimumSize = new Size(34, 28);
            volUpBtn.Margin = new Padding(0, 2, 0, 0);
            volDownBtn.Click += (s, e) =>
            {
                _audioVolumePct = Math.Max(10, _audioVolumePct - 10);
                _audio.MasterGain = _audioVolumePct / 100F;
                _audioVolumeValueLabel.Text = _audioVolumePct + "%";
            };
            volUpBtn.Click += (s, e) =>
            {
                _audioVolumePct = Math.Min(100, _audioVolumePct + 10);
                _audio.MasterGain = _audioVolumePct / 100F;
                _audioVolumeValueLabel.Text = _audioVolumePct + "%";
            };
            audioCtrlRow.Controls.Add(_audioEnabledCheck);
            audioCtrlRow.Controls.Add(volLabel);
            audioCtrlRow.Controls.Add(volDownBtn);
            audioCtrlRow.Controls.Add(_audioVolumeValueLabel);
            audioCtrlRow.Controls.Add(volUpBtn);
            s2Layout.Controls.Add(audioCtrlRow, 0, 1);

            var zoneTable = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 6, RowCount = 8 };
            zoneTable.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 185));
            zoneTable.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 185));
            zoneTable.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            zoneTable.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            zoneTable.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            zoneTable.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            var orderedAnts = new[] { 1, 2, 5, 6, 7, 8, 3, 4 };
            for (var r = 0; r < orderedAnts.Length; r++)
            {
                var ant = orderedAnts[r];
                zoneTable.RowStyles.Add(new RowStyle(SizeType.Absolute, 36));
                var nameLbl = new Label { Text = ChuteZoneMapper.FriendlyLabel(ant), AutoSize = true, ForeColor = StationTheme.TextPrimary, Font = StationTheme.FontBodyBold, Anchor = AnchorStyles.Left };
                var toneLbl = new Label { Text = StationAudioEngine.DescribeTone(ant), AutoSize = true, ForeColor = StationTheme.TextSecondary, Font = StationTheme.FontCaption, Anchor = AnchorStyles.Left };
                var rssiLbl = new Label { Text = "Waiting for signal", AutoSize = true, ForeColor = StationTheme.TextMuted, Font = StationTheme.FontCaption, Anchor = AnchorStyles.Left };
                _testZoneRssiLabels[ant] = rssiLbl;

                var playBtn = StationTheme.CreateButton("Play", StationTheme.NeutralBtn, null, 28);
                playBtn.MinimumSize = new Size(58, 28);
                playBtn.Click += (s, e) => _audio.PlayZoneTone(ant, -50, true);

                var soloBtn = StationTheme.CreateButton("Solo", StationTheme.NeutralBtn, null, 28);
                soloBtn.MinimumSize = new Size(58, 28);
                _testZoneSoloBtns[ant] = soloBtn;
                soloBtn.Click += (s, e) =>
                {
                    _audio.SoloAntenna = _audio.SoloAntenna == ant ? 0 : ant;
                    RefreshAudioZoneButtons();
                };

                var muteBtn = StationTheme.CreateButton("Mute", StationTheme.NeutralBtn, null, 28);
                muteBtn.MinimumSize = new Size(60, 28);
                _testZoneMuteBtns[ant] = muteBtn;
                muteBtn.Click += (s, e) =>
                {
                    _audio.SetMuted(ant, !_audio.IsMuted(ant));
                    RefreshAudioZoneButtons();
                };

                zoneTable.Controls.Add(nameLbl, 0, r);
                zoneTable.Controls.Add(toneLbl, 1, r);
                zoneTable.Controls.Add(rssiLbl, 2, r);
                zoneTable.Controls.Add(playBtn, 3, r);
                zoneTable.Controls.Add(soloBtn, 4, r);
                zoneTable.Controls.Add(muteBtn, 5, r);
            }
            s2Layout.Controls.Add(zoneTable, 0, 2);
            step2.Controls.Add(s2Layout);

            // Step 3: Live Symmetry & Sequence Check
            var step3 = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 8) };
            var s3Flow = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            s3Flow.Controls.Add(StationTheme.CreateHeading("Step 3: Left vs. Right Balance & Walk Sequence"));
            _balanceVerdictLabel.Text = "Walk through the chute to measure Left vs. Right beam symmetry.";
            _balanceVerdictLabel.AutoSize = true;
            _balanceVerdictLabel.ForeColor = StationTheme.TextSecondary;
            _balanceVerdictLabel.Margin = new Padding(0, 4, 0, 6);
            _sequenceCheckLabel.Text = "Sequence Check: [ ] Before Line  ->  [ ] Finish Mat  ->  [ ] After Line";
            _sequenceCheckLabel.AutoSize = true;
            _sequenceCheckLabel.Font = StationTheme.FontBodyBold;
            _sequenceCheckLabel.ForeColor = StationTheme.TextPrimary;
            s3Flow.Controls.Add(_balanceVerdictLabel);
            s3Flow.Controls.Add(_sequenceCheckLabel);
            step3.Controls.Add(s3Flow);

            stack.Controls.Add(step1, 0, 0);
            stack.Controls.Add(step2, 0, 1);
            stack.Controls.Add(step3, 0, 2);
            page.Controls.Add(stack);
            return page;
        }

        private Panel BuildBackupsPage()
        {
            var page = new BufferedPanel { Dock = DockStyle.Fill, AutoScroll = true, BackColor = StationTheme.CanvasBg };
            var stack = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1, RowCount = 3 };
            stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            // 4-Tier Backup Status Grid
            var grid = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 2, Margin = new Padding(0, 0, 0, 14) };
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));

            grid.Controls.Add(BuildBackupStatusCard("1. Station Waiting Queue", "Pending scans awaiting local hub sync (spool.ndjson).", _spoolCardMetric, "Send Now", (s, e) => _bridge.WakeSendLoopImmediate()), 0, 0);
            grid.Controls.Add(BuildBackupStatusCard("2. Daily Blackbox (Never Deleted)", "Append-only daily archive (archive/scans-YYYYMMDD.ndjson).", _archiveCardMetric, "Open Folder", (s, e) => OpenSpoolFolder()), 1, 0);
            grid.Controls.Add(BuildBackupStatusCard("3. Local Hub Copy", "Saved locally by RacePulse server on this laptop.", _serverWalCardMetric, "Start / Check Hub", async (s, e) => await StartLocalConsoleAsync(false)), 0, 1);

            // Card 4: USB Auto-Mirror with folder selector
            var usbCard = new RoundedCardPanel { Dock = DockStyle.Fill, AutoSize = true, MinimumSize = new Size(0, 182), Margin = new Padding(6) };
            var usbStack = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            usbStack.Controls.Add(StationTheme.CreateHeading("4. USB Flash Drive Auto-Mirror"));
            usbStack.Controls.Add(StationTheme.CreateCaption("Mirrors today's blackbox file every 5 seconds whenever your USB drive is plugged in."));
            _usbCardMetric.Text = "Not configured";
            _usbCardMetric.AutoSize = true;
            _usbCardMetric.Font = StationTheme.FontBodyBold;
            _usbCardMetric.ForeColor = StationTheme.TextPrimary;
            _usbCardMetric.Margin = new Padding(0, 4, 0, 8);
            _usbFolderInput.Width = 340;
            _usbFolderInput.BackColor = StationTheme.CardInsetBg;
            _usbFolderInput.ForeColor = StationTheme.TextPrimary;
            _usbFolderInput.BorderStyle = BorderStyle.FixedSingle;
            _usbFolderInput.Margin = new Padding(0, 0, 0, 8);
            var usbBtnRow = new FlowLayoutPanel { AutoSize = true, WrapContents = true };
            var browseUsbBtn = StationTheme.CreateButton("Choose USB Folder", StationTheme.NeutralBtn, null, 30);
            browseUsbBtn.Click += (s, e) => ChooseUsbMirrorFolder();
            var syncUsbBtn = StationTheme.CreateButton("Mirror Now", StationTheme.TestBlue, null, 30);
            syncUsbBtn.Click += (s, e) =>
            {
                SaveSettings(ReadConfig());
                _bridge.ForceUsbMirrorNow();
                AddLog("USB mirror check: " + _bridge.LastUsbMirrorStatus, false);
            };
            usbBtnRow.Controls.Add(browseUsbBtn);
            usbBtnRow.Controls.Add(syncUsbBtn);
            usbStack.Controls.Add(_usbCardMetric);
            usbStack.Controls.Add(_usbFolderInput);
            usbStack.Controls.Add(usbBtnRow);
            usbCard.Controls.Add(usbStack);
            grid.Controls.Add(usbCard, 1, 1);

            // Controlled Recovery Actions
            var actionsCard = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            var actionsFlow = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            actionsFlow.Controls.Add(StationTheme.CreateHeading("Recovery & Pre-Gun Tools"));
            var btnBar = new FlowLayoutPanel { AutoSize = true, WrapContents = true, Margin = new Padding(0, 6, 0, 0) };
            ConfigureButtonInline(_flushSpoolKeepBtn, StationTheme.TestBlue, StationTheme.TextPrimary, 34);
            _flushSpoolKeepBtn.Text = "Send Queue (Keep Spool)";
            _flushSpoolKeepBtn.Click += async (s, e) => await FlushSpoolKeepAsync();

            ConfigureButtonInline(_replayDeadLetterBtn, StationTheme.NeutralBtn, StationTheme.TextPrimary, 34);
            _replayDeadLetterBtn.Text = "Replay Failed Scans";
            _replayDeadLetterBtn.Click += (s, e) => ReplayDeadLetter();

            ConfigureButtonInline(_clearDedupeBtn, StationTheme.NeutralBtn, StationTheme.TextPrimary, 34);
            _clearDedupeBtn.Text = "Clear Pre-Gun Duplicate Cache";
            _clearDedupeBtn.Click += (s, e) => _bridge.ResetDedupeCache();

            var exportBackupBtn = StationTheme.CreateButton("Export Backup Copy", StationTheme.NeutralBtn, null, 34);
            exportBackupBtn.Click += (s, e) => ExportBackupCopy();

            btnBar.Controls.Add(_flushSpoolKeepBtn);
            btnBar.Controls.Add(_replayDeadLetterBtn);
            btnBar.Controls.Add(_clearDedupeBtn);
            btnBar.Controls.Add(exportBackupBtn);
            actionsFlow.Controls.Add(btnBar);
            actionsCard.Controls.Add(actionsFlow);

            // Guarded Danger Zone
            var dangerCard = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, BorderColor = StationTheme.BrandRedDark };
            var dangerFlow = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            var dangerTitle = StationTheme.CreateHeading("Clear Active Waiting Queue");
            dangerTitle.ForeColor = StationTheme.ErrorRedText;
            dangerFlow.Controls.Add(dangerTitle);
            dangerFlow.Controls.Add(StationTheme.CreateCaption("Only clears unsent/failed waiting files. Requires typing RESET and NEVER deletes your Daily Blackbox archive."));
            ConfigureButtonInline(_resetQueueBtn, StationTheme.BrandRedDark, StationTheme.TextPrimary, 34);
            _resetQueueBtn.Text = "Clear Waiting Queue...";
            _resetQueueBtn.Margin = new Padding(0, 6, 0, 0);
            _resetQueueBtn.Click += async (s, e) => await ResetQueueAsync();
            dangerFlow.Controls.Add(_resetQueueBtn);
            dangerCard.Controls.Add(dangerFlow);

            stack.Controls.Add(grid, 0, 0);
            stack.Controls.Add(actionsCard, 0, 1);
            stack.Controls.Add(dangerCard, 0, 2);
            page.Controls.Add(stack);
            return page;
        }

        private Panel BuildSettingsPage()
        {
            var page = new BufferedPanel { Dock = DockStyle.Fill, AutoScroll = true, BackColor = StationTheme.CanvasBg };
            var stack = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1, RowCount = 3 };
            stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            // Section 1: Automatic CPU Core & Memory Allocation (User Requested!)
            var perfCard = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            var perfLayout = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 5 };
            perfLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 210));
            perfLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            var perfTitle = StationTheme.CreateHeading("Automatic CPU Core & Memory Allocation");
            perfLayout.Controls.Add(perfTitle, 0, 0);
            perfLayout.SetColumnSpan(perfTitle, 2);

            _resourceModeCombo.DropDownStyle = ComboBoxStyle.DropDownList;
            _resourceModeCombo.Width = 300;
            _resourceModeCombo.Items.AddRange(new object[]
            {
                "Auto (Recommended, scales when needed)",
                "Always Max Performance",
                "OS Default (Low Power)"
            });
            _resourceModeCombo.SelectedIndex = 0;
            _resourceModeCombo.SelectedIndexChanged += (s, e) => OnResourceSettingsChanged();
            AddSettingsRow(perfLayout, "Resource Profile", _resourceModeCombo, 1);

            var togglesFlow = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            _autoCoreCheck.Text = "Auto-allocate dedicated CPU cores during Live Race and bursts";
            _autoCoreCheck.UseMnemonic = false;
            _autoCoreCheck.Checked = true;
            _autoCoreCheck.AutoSize = true;
            _autoCoreCheck.ForeColor = StationTheme.TextPrimary;
            _autoCoreCheck.CheckedChanged += (s, e) => OnResourceSettingsChanged();
            _autoMemoryCheck.Text = "Auto-scale ring buffers and pause-free GC when needed (RAM-guarded)";
            _autoMemoryCheck.UseMnemonic = false;
            _autoMemoryCheck.Checked = true;
            _autoMemoryCheck.AutoSize = true;
            _autoMemoryCheck.ForeColor = StationTheme.TextPrimary;
            _autoMemoryCheck.CheckedChanged += (s, e) => OnResourceSettingsChanged();
            togglesFlow.Controls.Add(_autoCoreCheck);
            togglesFlow.Controls.Add(_autoMemoryCheck);
            AddSettingsRow(perfLayout, "Automatic Scaling", togglesFlow, 2);

            _maxMemoryCapCombo.DropDownStyle = ComboBoxStyle.DropDownList;
            _maxMemoryCapCombo.Width = 160;
            _maxMemoryCapCombo.Items.AddRange(new object[] { "256 MB", "512 MB (Default)", "1024 MB", "2048 MB" });
            _maxMemoryCapCombo.SelectedIndex = 1;
            _maxMemoryCapCombo.SelectedIndexChanged += (s, e) => OnResourceSettingsChanged();
            AddSettingsRow(perfLayout, "Max Memory Safety Cap", _maxMemoryCapCombo, 3);

            _resourceTelemetryLabel.Text = "Telemetry: Idle · waiting for sample";
            _resourceTelemetryLabel.AutoSize = true;
            _resourceTelemetryLabel.ForeColor = StationTheme.TestBlueText;
            _resourceTelemetryLabel.Font = StationTheme.FontCaptionBold;
            _resourceTelemetryLabel.Margin = new Padding(0, 8, 0, 0);
            perfLayout.Controls.Add(_resourceTelemetryLabel, 0, 4);
            perfLayout.SetColumnSpan(_resourceTelemetryLabel, 2);
            perfCard.Controls.Add(perfLayout);

            // Section 2: Reader, Antennas & Crossing Presets
            var readerCard = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            var rl = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 8 };
            rl.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 210));
            rl.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            var rTitle = StationTheme.CreateHeading("Reader, Antennas & Timing Accuracy");
            rl.Controls.Add(rTitle, 0, 0);
            rl.SetColumnSpan(rTitle, 2);

            var ipPortRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false };
            _readerIp.Width = 170;
            _readerIp.BackColor = StationTheme.CardInsetBg;
            _readerIp.ForeColor = StationTheme.TextPrimary;
            _readerPort.Minimum = 1;
            _readerPort.Maximum = 65535;
            _readerPort.Value = 1969;
            _readerPort.Width = 80;
            _readerPort.BackColor = StationTheme.CardInsetBg;
            _readerPort.ForeColor = StationTheme.TextPrimary;
            ipPortRow.Controls.Add(_readerIp);
            ipPortRow.Controls.Add(new Label { Text = "Port:", AutoSize = true, ForeColor = StationTheme.TextSecondary, Margin = new Padding(8, 4, 4, 0) });
            ipPortRow.Controls.Add(_readerPort);
            AddSettingsRow(rl, "Reader IP & TCP Port", ipPortRow, 1);

            _stationProfile.DropDownStyle = ComboBoxStyle.DropDownList;
            _stationProfile.Width = 300;
            _stationProfile.Items.AddRange(new object[]
            {
                "Finish Line (ANT1-2, 4000ms)",
                "Finish Cross-Fire + Mats (ANT1-8, 4000ms)",
                "Mass Start + Mat (ANT1-4, 750ms)",
                "Check-In Desk (ANT1, 2000ms)"
            });
            _stationProfile.SelectedIndex = 0;
            _stationProfile.SelectedIndexChanged += (s, e) => ApplyStationProfileSelection();
            AddSettingsRow(rl, "Station Preset", _stationProfile, 2);

            _antennas.Height = 56;
            _antennas.Width = 420;
            _antennas.MultiColumn = true;
            _antennas.ColumnWidth = 96;
            _antennas.CheckOnClick = true;
            _antennas.BackColor = StationTheme.CardInsetBg;
            _antennas.ForeColor = StationTheme.TextPrimary;
            for (var i = 1; i <= 8; i++) _antennas.Items.Add("ANT" + i, i <= 2);
            AddSettingsRow(rl, "Active Ports (ANT1-8)", _antennas, 3);

            var powerRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false };
            _txPowerInput.Minimum = 15;
            _txPowerInput.Maximum = 33;
            _txPowerInput.Value = 30;
            _txPowerInput.Width = 68;
            _txPowerInput.BackColor = StationTheme.CardInsetBg;
            _txPowerInput.ForeColor = StationTheme.TextPrimary;
            var applyPowerBtn = StationTheme.CreateButton("Apply TX Power (dBm)", StationTheme.NeutralBtn, null, 28);
            applyPowerBtn.Click += (s, e) =>
            {
                var p = (int)_txPowerInput.Value;
                var powers = Enumerable.Repeat(p, 8).ToArray();
                if (_bridge.ApplyAntennaPowers(powers))
                    AddLog("Applied " + p + " dBm TX power to reader ports.", false);
                else
                    AddLog("Connect reader first to apply live TX power (" + p + " dBm saved for next connect).", false, BridgeLogCategory.Warning);
                SaveSettings(ReadConfig());
            };
            powerRow.Controls.Add(_txPowerInput);
            powerRow.Controls.Add(applyPowerBtn);
            AddSettingsRow(rl, "RF TX Power (15-33 dBm)", powerRow, 4);

            var dedupeRow = new FlowLayoutPanel { AutoSize = true, WrapContents = true };
            _dedupe.Minimum = 250;
            _dedupe.Maximum = 60000;
            _dedupe.Increment = 250;
            _dedupe.Value = 4000;
            _dedupe.Width = 86;
            _dedupe.BackColor = StationTheme.CardInsetBg;
            _dedupe.ForeColor = StationTheme.TextPrimary;
            _dedupeAcrossAntennas.Text = "Dedupe across all antennas";
            _dedupeAcrossAntennas.Checked = true;
            _dedupeAcrossAntennas.AutoSize = true;
            _dedupeAcrossAntennas.ForeColor = StationTheme.TextPrimary;
            _dedupeAcrossAntennas.Margin = new Padding(10, 4, 0, 0);
            dedupeRow.Controls.Add(_dedupe);
            dedupeRow.Controls.Add(_dedupeAcrossAntennas);
            AddSettingsRow(rl, "Duplicate Guard (ms)", dedupeRow, 5);

            var readerActions = new FlowLayoutPanel { AutoSize = true, WrapContents = true };
            ConfigureButtonInline(_testReaderBtn, StationTheme.TestBlue, StationTheme.TextPrimary, 32);
            _testReaderBtn.Text = "Test Reader Connection";
            _testReaderBtn.Click += async (s, e) => await TestReaderAsync();
            var presetsBtn = StationTheme.CreateButton("Laptop Network & Presets", StationTheme.NeutralBtn, null, 32);
            presetsBtn.Click += (s, e) => OpenSetupPresetsDialog();
            var cwShortcutBtn = StationTheme.CreateButton("Open Crossing Window", StationTheme.NeutralBtn, null, 32);
            cwShortcutBtn.Click += (s, e) => OpenCrossingWindowInspector();
            var saveSettingsBtn = StationTheme.CreateButton("Save Settings", StationTheme.ReadyGreenBg, StationTheme.ReadyGreenText, 32);
            saveSettingsBtn.Click += (s, e) =>
            {
                var cfg = ReadConfig();
                SaveSettings(cfg);
                AddLog("Settings saved.", false);
            };
            readerActions.Controls.Add(_testReaderBtn);
            readerActions.Controls.Add(presetsBtn);
            readerActions.Controls.Add(cwShortcutBtn);
            readerActions.Controls.Add(saveSettingsBtn);
            AddSettingsRow(rl, "Hardware Tools", readerActions, 6);
            readerCard.Controls.Add(rl);

            // Section 3: Local Server, Bridge Key & 250-Line Circular Diagnostic Log
            var srvCard = new RoundedCardPanel { Dock = DockStyle.Top, AutoSize = true, Margin = new Padding(0, 0, 0, 8) };
            var sl = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, RowCount = 6 };
            sl.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 210));
            sl.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            var sTitle = StationTheme.CreateHeading("Local Server, Bridge Key & Diagnostic Log (250-Line Ring)");
            sl.Controls.Add(sTitle, 0, 0);
            sl.SetColumnSpan(sTitle, 2);

            _endpoint.Width = 380;
            _endpoint.BackColor = StationTheme.CardInsetBg;
            _endpoint.ForeColor = StationTheme.TextPrimary;
            AddSettingsRow(sl, "LAN API Endpoint", _endpoint, 1);

            var keyRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false };
            _bridgeKeyBox.Width = 260;
            _bridgeKeyBox.UseSystemPasswordChar = true;
            _bridgeKeyBox.BackColor = StationTheme.CardInsetBg;
            _bridgeKeyBox.ForeColor = StationTheme.TextPrimary;
            ConfigureButtonInline(_toggleKeyBtn, StationTheme.NeutralBtn, StationTheme.TextPrimary, 28);
            _toggleKeyBtn.Text = "Show";
            _toggleKeyBtn.Click += (s, e) =>
            {
                _bridgeKeyBox.UseSystemPasswordChar = !_bridgeKeyBox.UseSystemPasswordChar;
                _toggleKeyBtn.Text = _bridgeKeyBox.UseSystemPasswordChar ? "Show" : "Hide";
            };
            var genKeyBtn = StationTheme.CreateButton("Rotate Key", StationTheme.NeutralBtn, null, 28);
            genKeyBtn.Click += (s, e) =>
            {
                _bridgeKeyBox.Text = BridgeConfig.GenerateSecureBridgeKey();
                SaveSettings(ReadConfig());
                AddLog("Generated new 64-character Bridge Key. Restart Local Hub to sync.", false);
            };
            keyRow.Controls.Add(_bridgeKeyBox);
            keyRow.Controls.Add(_toggleKeyBtn);
            keyRow.Controls.Add(genKeyBtn);
            AddSettingsRow(sl, "Bridge Key", keyRow, 2);

            var raceRow = new FlowLayoutPanel { AutoSize = true, WrapContents = true };
            _raceId.Width = 200;
            _raceId.BackColor = StationTheme.CardInsetBg;
            _raceId.ForeColor = StationTheme.TextPrimary;
            ConfigureButtonInline(_startHubBtn, StationTheme.TestBlue, StationTheme.TextPrimary, 28);
            _startHubBtn.Text = "Start / Sync Local Hub";
            _startHubBtn.Click += async (s, e) => await StartLocalConsoleAsync(true);
            _serverProcessStatsLabel.AutoSize = true;
            _serverProcessStatsLabel.ForeColor = StationTheme.TextSecondary;
            _serverProcessStatsLabel.Font = StationTheme.FontCaption;
            _serverProcessStatsLabel.Margin = new Padding(8, 6, 0, 0);
            _serverProcessStatsLabel.Text = "Local Hub: Not started";
            raceRow.Controls.Add(_raceId);
            raceRow.Controls.Add(_startHubBtn);
            raceRow.Controls.Add(_serverProcessStatsLabel);
            AddSettingsRow(sl, "Optional Fixed Race ID", raceRow, 3);

            var logTools = new FlowLayoutPanel { AutoSize = true, WrapContents = true };
            _errorsOnlyLogCheck.Text = "Errors and warnings only";
            _errorsOnlyLogCheck.UseMnemonic = false;
            _errorsOnlyLogCheck.AutoSize = true;
            _errorsOnlyLogCheck.ForeColor = StationTheme.TextSecondary;
            _errorsOnlyLogCheck.Margin = new Padding(0, 6, 12, 0);
            _errorsOnlyLogCheck.CheckedChanged += (s, e) => { _renderedLogVersion = -1; };
            var copyAllBtn = StationTheme.CreateButton("Copy Log", StationTheme.NeutralBtn, null, 26);
            copyAllBtn.Click += (s, e) => SafeSetClipboardText(_settingsLogBox.Text);
            var clearLogBtn = StationTheme.CreateButton("Clear", StationTheme.NeutralBtn, null, 26);
            clearLogBtn.Click += (s, e) =>
            {
                lock (_logRingLock) { _logRingHead = 0; _logRingCount = 0; _logRingVersion++; }
            };
            logTools.Controls.Add(_errorsOnlyLogCheck);
            logTools.Controls.Add(copyAllBtn);
            logTools.Controls.Add(clearLogBtn);
            sl.Controls.Add(logTools, 0, 4);
            sl.SetColumnSpan(logTools, 2);

            _settingsLogBox.Multiline = true;
            _settingsLogBox.ReadOnly = true;
            _settingsLogBox.ScrollBars = ScrollBars.Vertical;
            _settingsLogBox.WordWrap = false;
            _settingsLogBox.Height = 170;
            _settingsLogBox.Dock = DockStyle.Top;
            _settingsLogBox.BackColor = StationTheme.CardInsetBg;
            _settingsLogBox.ForeColor = StationTheme.TextSecondary;
            _settingsLogBox.Font = StationTheme.FontMono;
            _settingsLogBox.BorderStyle = BorderStyle.FixedSingle;
            sl.Controls.Add(_settingsLogBox, 0, 5);
            sl.SetColumnSpan(_settingsLogBox, 2);
            srvCard.Controls.Add(sl);

            stack.Controls.Add(perfCard, 0, 0);
            stack.Controls.Add(readerCard, 0, 1);
            stack.Controls.Add(srvCard, 0, 2);
            page.Controls.Add(stack);
            return page;
        }

        private Panel BuildBackupStatusCard(string title, string subtitle, Label metricLabel, string buttonText, EventHandler onClick)
        {
            var card = new RoundedCardPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(6) };
            var flow = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            flow.Controls.Add(StationTheme.CreateHeading(title));
            flow.Controls.Add(StationTheme.CreateCaption(subtitle));
            metricLabel.Text = "Checking...";
            metricLabel.AutoSize = true;
            metricLabel.Font = StationTheme.FontBodyBold;
            metricLabel.ForeColor = StationTheme.TextPrimary;
            metricLabel.Margin = new Padding(0, 4, 0, 8);
            flow.Controls.Add(metricLabel);
            var btn = StationTheme.CreateButton(buttonText, StationTheme.NeutralBtn, null, 30);
            btn.Click += onClick;
            flow.Controls.Add(btn);
            card.Controls.Add(flow);
            return card;
        }

        private static void AddSettingsRow(TableLayoutPanel layout, string label, Control field, int row)
        {
            var lbl = new Label
            {
                Text = label,
                AutoSize = true,
                UseMnemonic = false,
                ForeColor = StationTheme.TextSecondary,
                Font = StationTheme.FontBody,
                Margin = new Padding(0, 7, 10, 6)
            };
            field.Margin = new Padding(0, 4, 0, 6);
            layout.Controls.Add(lbl, 0, row);
            layout.Controls.Add(field, 1, row);
        }

        private static void ConfigureHealthPill(Button btn, string text, Color bg, Color fg)
        {
            btn.Text = text;
            btn.AutoSize = true;
            btn.Height = 30;
            btn.Padding = new Padding(10, 0, 10, 0);
            btn.FlatStyle = FlatStyle.Flat;
            btn.BackColor = bg;
            btn.ForeColor = fg;
            btn.Font = StationTheme.FontCaptionBold;
            btn.Cursor = Cursors.Hand;
            btn.Margin = new Padding(0, 0, 8, 0);
            btn.FlatAppearance.BorderSize = 0;
        }

        private static void ConfigureModeButton(Button btn, string text, Color bg)
        {
            btn.Text = text;
            btn.AutoSize = true;
            btn.Height = 32;
            btn.Padding = new Padding(10, 0, 10, 0);
            btn.FlatStyle = FlatStyle.Flat;
            btn.BackColor = bg;
            btn.ForeColor = StationTheme.TextPrimary;
            btn.Font = StationTheme.FontCaptionBold;
            btn.Cursor = Cursors.Hand;
            btn.Margin = new Padding(0, 0, 4, 0);
            btn.FlatAppearance.BorderSize = 1;
            btn.FlatAppearance.BorderColor = StationTheme.CardBorder;
        }

        private static void ConfigureButtonInline(Button btn, Color bg, Color fg, int height)
        {
            btn.AutoSize = true;
            btn.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            btn.Height = height;
            btn.Padding = new Padding(12, 0, 12, 0);
            btn.FlatStyle = FlatStyle.Flat;
            btn.BackColor = bg;
            btn.ForeColor = fg;
            btn.Font = StationTheme.FontBodyBold;
            btn.UseMnemonic = false;
            btn.Cursor = Cursors.Hand;
            btn.Margin = new Padding(0, 0, 8, 6);
            btn.FlatAppearance.BorderSize = 0;
        }

        private void ConfigureNavButton(Button btn, string text, int index)
        {
            btn.Text = "  " + text;
            btn.Width = 166;
            btn.Height = 44;
            btn.TextAlign = ContentAlignment.MiddleLeft;
            btn.FlatStyle = FlatStyle.Flat;
            btn.Font = StationTheme.FontBodyBold;
            btn.UseMnemonic = false;
            btn.Cursor = Cursors.Hand;
            btn.Margin = new Padding(0, 0, 0, 6);
            btn.FlatAppearance.BorderSize = 0;
            btn.Click += (s, e) => SelectNavPage(index);
        }

        private void SelectNavPage(int index)
        {
            _activeNavIndex = index;
            _homePage.Visible = index == 0;
            _testChipPage.Visible = index == 1;
            _backupsPage.Visible = index == 2;
            _settingsPage.Visible = index == 3;

            var navs = new[] { _navHomeBtn, _navTestBtn, _navBackupsBtn, _navSettingsBtn };
            for (var i = 0; i < navs.Length; i++)
            {
                var active = i == index;
                navs[i].BackColor = active ? StationTheme.CardBg : Color.Transparent;
                navs[i].ForeColor = active ? StationTheme.TextPrimary : StationTheme.TextSecondary;
            }
            if (index == 3) _renderedLogVersion = -1;
        }

        private async Task SwitchOperatingModeAsync(BridgeOperatingMode targetMode)
        {
            if (targetMode == BridgeOperatingMode.ArmedCapture && _bridge.OperatingMode != BridgeOperatingMode.ArmedCapture)
            {
                var ok = MessageBox.Show(
                    this,
                    "Start Live Race capture now?\r\n\r\nAll official runner tags crossing the chute will be recorded and saved to RacePulse. Any locked Test Chip stays filtered out.",
                    "Start Live Race Capture",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question);
                if (ok != DialogResult.Yes) return;
            }
            else if (_bridge.IsRunning && _bridge.OperatingMode == BridgeOperatingMode.ArmedCapture && targetMode != BridgeOperatingMode.ArmedCapture)
            {
                var ok = MessageBox.Show(
                    this,
                    "Leave Live Race capture and switch to " + (targetMode == BridgeOperatingMode.Standby ? "Standby" : "Test Chip") + "?\r\n\r\nOfficial runner crossings will pause while you are out of Live Race mode.",
                    "Pause Live Race Capture",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2);
                if (ok != DialogResult.Yes) return;
            }

            if (targetMode == BridgeOperatingMode.Standby)
            {
                if (_bridge.IsRunning)
                {
                    _bridge.SetOperatingMode(BridgeOperatingMode.Standby);
                }
                RefreshModeControls(BridgeOperatingMode.Standby);
                return;
            }

            if (!_bridge.IsRunning)
            {
                var started = await StartBridgeForModeAsync(targetMode);
                if (!started)
                {
                    RefreshModeControls(BridgeOperatingMode.Standby);
                    return;
                }
            }
            else
            {
                _bridge.SetOperatingMode(targetMode);
            }

            RefreshModeControls(targetMode);
            if (targetMode == BridgeOperatingMode.AlignmentTest)
                SelectNavPage(1);
        }

        private async Task<bool> StartBridgeForModeAsync(BridgeOperatingMode initialMode)
        {
            try
            {
                var config = ReadConfig();
                if (string.IsNullOrWhiteSpace(config.BridgeKey) || config.BridgeKey.Length < 32)
                {
                    config.BridgeKey = BridgeConfig.GenerateSecureBridgeKey();
                    _bridgeKeyBox.Text = config.BridgeKey;
                }
                SaveSettings(config);

                Uri endpointUri;
                if (Uri.TryCreate(config.RacePulseEndpoint, UriKind.Absolute, out endpointUri) && endpointUri.IsLoopback)
                {
                    await StartLocalConsoleAsync(true);
                }

                await Task.Run(() => _bridge.Start(config, initialMode));
                return true;
            }
            catch (Exception ex)
            {
                AddLog("Could not start reader: " + ex.Message, true, BridgeLogCategory.Error);
                MessageBox.Show(this, ex.Message, "Reader Connection", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return false;
            }
        }

        private void RefreshModeControls(BridgeOperatingMode mode)
        {
            _modeStandbyBtn.BackColor = mode == BridgeOperatingMode.Standby ? StationTheme.StandbySlate : StationTheme.NeutralBtn;
            _modeTestBtn.BackColor = mode == BridgeOperatingMode.AlignmentTest ? StationTheme.TestBlue : StationTheme.NeutralBtn;
            _modeLiveBtn.BackColor = mode == BridgeOperatingMode.ArmedCapture ? StationTheme.BrandRed : StationTheme.NeutralBtn;

            _modeAccentBar.BackColor = mode == BridgeOperatingMode.ArmedCapture
                ? StationTheme.BrandRed
                : mode == BridgeOperatingMode.AlignmentTest
                    ? StationTheme.TestBlue
                    : StationTheme.StandbySlate;

            _crossingWindowBtn.Text = _crossingWindowEnabled
                ? "Crossing Window: ON (" + _crossingWindowMs + "ms)"
                : "Crossing Window: OFF";
            _crossingWindowBtn.BackColor = _crossingWindowEnabled ? StationTheme.ReadyGreenBg : StationTheme.NeutralBtn;
            _crossingWindowBtn.ForeColor = _crossingWindowEnabled ? StationTheme.ReadyGreenText : StationTheme.TextPrimary;
        }

        private void OpenCrossingWindowInspector()
        {
            if (_crossingDialog != null && !_crossingDialog.IsDisposed)
            {
                _crossingDialog.BringToFront();
                _crossingDialog.Focus();
                return;
            }
            _crossingDialog = new CrossingWindowDialog(_bridge, _crossingWindowEnabled, _crossingWindowMs, (on, ms) =>
            {
                _crossingWindowEnabled = on;
                _crossingWindowMs = ms;
                SaveSettings(ReadConfig());
                RefreshModeControls(_bridge.IsRunning ? _bridge.OperatingMode : BridgeOperatingMode.Standby);
            });
            _crossingDialog.Owner = this;
            _crossingDialog.Show();
        }

        private async Task CaptureAndLockStrongestChipAsync()
        {
            if (!_bridge.IsRunning)
            {
                var ok = await StartBridgeForModeAsync(BridgeOperatingMode.AlignmentTest);
                if (!ok) return;
                RefreshModeControls(BridgeOperatingMode.AlignmentTest);
            }
            else if (_bridge.OperatingMode != BridgeOperatingMode.AlignmentTest)
            {
                _bridge.SetOperatingMode(BridgeOperatingMode.AlignmentTest);
                RefreshModeControls(BridgeOperatingMode.AlignmentTest);
            }

            lock (_testCalLock)
            {
                _scanStrongestRssi.Clear();
                _capturingStrongestChip = true;
                _captureStrongestEndTick = Stopwatch.GetTimestamp() + (long)(2.5 * Stopwatch.Frequency);
            }
            _lockStrongestBtn.Enabled = false;
            _lockStrongestBtn.Text = "Scanning (2.5s)... Hold chip near mat";
            await Task.Delay(2600);
            if (IsDisposed || Disposing) return;

            string bestEpc = "";
            int bestRssi = -999;
            lock (_testCalLock)
            {
                _capturingStrongestChip = false;
                foreach (var kv in _scanStrongestRssi)
                {
                    if (kv.Value > bestRssi)
                    {
                        bestRssi = kv.Value;
                        bestEpc = kv.Key;
                    }
                }
            }
            _lockStrongestBtn.Enabled = true;
            _lockStrongestBtn.Text = "Scan & Lock Strongest Chip";

            if (!string.IsNullOrEmpty(bestEpc))
            {
                _bridge.SetLockedTestChip(bestEpc);
                SaveSettings(ReadConfig());
                RefreshLockedChipUi();
                AddLog("Locked sandboxed test chip: " + bestEpc + " (" + bestRssi + " dBm).", false);
            }
            else
            {
                AddLog("No tag detected during 2.5s scan. Hold your test chip closer to an antenna and try again.", false, BridgeLogCategory.Warning);
            }
        }

        private void RefreshLockedChipUi()
        {
            var epc = _bridge.LockedTestChipEpc;
            _lockedChipLabel.Text = string.IsNullOrWhiteSpace(epc)
                ? "No test chip locked yet"
                : "Locked: TEST-CHIP (" + (epc.Length > 12 ? ("..." + epc.Substring(epc.Length - 10)) : epc) + ")";
            _lockedChipLabel.ForeColor = string.IsNullOrWhiteSpace(epc) ? StationTheme.TextSecondary : StationTheme.ReadyGreenText;
        }

        private void RefreshAudioZoneButtons()
        {
            var solo = _audio.SoloAntenna;
            for (var ant = 1; ant <= 8; ant++)
            {
                if (_testZoneSoloBtns[ant] != null)
                {
                    _testZoneSoloBtns[ant].BackColor = solo == ant ? StationTheme.TestBlue : StationTheme.NeutralBtn;
                }
                if (_testZoneMuteBtns[ant] != null)
                {
                    var muted = _audio.IsMuted(ant);
                    _testZoneMuteBtns[ant].BackColor = muted ? StationTheme.BrandRedDark : StationTheme.NeutralBtn;
                    _testZoneMuteBtns[ant].Text = muted ? "Muted" : "Mute";
                }
            }
        }

        // ========== 100ms (10 FPS) LOCK-FREE UI REFRESH TICK ==========
        private void OnUiRefreshTick()
        {
            if (IsDisposed || Disposing) return;

            var activeAnts = GetSelectedAntennas();
            _chuteMap.UpdateSnapshot(activeAnts, _bridge.AntennaPowersDbm, _antennaScanCounts, _antennaLastRssi, _antennaLastHitTicks);

            var pending = _bridge.PendingCount;
            var failed = _bridge.DeadLetterCount;
            var delivered = Interlocked.Read(ref _totalDeliveredCount);

            // Top health pills
            UpdateHealthPills(pending, failed, activeAnts.Length);

            // Home safety card
            if (pending == 0 && failed == 0)
            {
                _safetyHeadline.Text = "All " + delivered.ToString("N0") + " scans saved safely. Nothing waiting.";
                _safetyHeadline.ForeColor = StationTheme.ReadyGreenText;
            }
            else
            {
                _safetyHeadline.Text = pending.ToString("N0") + " waiting to send" + (failed > 0 ? (" · " + failed + " failed") : "") + " (" + delivered.ToString("N0") + " saved)";
                _safetyHeadline.ForeColor = StationTheme.WarnAmberText;
            }
            _safetySubtext.Text = "Daily archive: scans-" + DateTime.UtcNow.ToString("yyyyMMdd", CultureInfo.InvariantCulture) + ".ndjson (Protected) · USB: " + _bridge.LastUsbMirrorStatus;

            // Recent detections ticker (repaint only when version changed)
            var recentVer = Interlocked.Read(ref _recentVersion);
            if (recentVer != _renderedRecentVersion)
            {
                _renderedRecentVersion = recentVer;
                PaintRecentDetections();
            }

            // Backups page metrics (update only when visible)
            if (_activeNavIndex == 2)
            {
                _spoolCardMetric.Text = pending.ToString("N0") + " waiting · " + failed.ToString("N0") + " failed";
                _archiveCardMetric.Text = "scans-" + DateTime.UtcNow.ToString("yyyyMMdd", CultureInfo.InvariantCulture) + ".ndjson (OK)";
                _serverWalCardMetric.Text = _raceSummary.Online
                    ? ("Online · " + _raceSummary.LocalRfidEventsCount.ToString("N0") + " raw / " + _raceSummary.LocalChipReadsCount.ToString("N0") + " splits")
                    : "Local Hub not running";
                _usbCardMetric.Text = _bridge.LastUsbMirrorStatus;
                UpdateQueueButtons(pending, failed);
            }

            // Test Chip live readouts (update only when visible)
            if (_activeNavIndex == 1)
            {
                PaintTestChipLiveMetrics();
            }

            // Settings telemetry & 250-line circular log (update only when visible)
            if (_activeNavIndex == 3)
            {
                PaintSettingsTelemetryAndLogs();
            }

            // Poll /api/bridge/race-summary every 2s (20 ticks)
            _healthPollTicks++;
            if (_healthPollTicks >= 20 && !_healthPollInFlight)
            {
                _healthPollTicks = 0;
                _ = PollRaceSummaryAsync();
            }
        }

        private void UpdateHealthPills(int pending, int failed, int activePorts)
        {
            if (!_bridge.IsRunning)
            {
                _readerHealthPill.Text = "Reader: Standby";
                _readerHealthPill.BackColor = StationTheme.StandbySlateBg;
                _readerHealthPill.ForeColor = StationTheme.StandbySlateText;
            }
            else if (_lastBridgeHealth == BridgeHealthState.Reconnecting || _lastBridgeHealth == BridgeHealthState.AuthError || _lastBridgeHealth == BridgeHealthState.EndpointError)
            {
                _readerHealthPill.Text = "Reader: Check This";
                _readerHealthPill.BackColor = StationTheme.WarnAmberBg;
                _readerHealthPill.ForeColor = StationTheme.WarnAmberText;
            }
            else
            {
                var tempSuffix = _bridge.ReaderTempCelsius >= 65.0 ? (" · " + Math.Round(_bridge.ReaderTempCelsius) + "C!") : "";
                _readerHealthPill.Text = "Reader: Ready (" + activePorts + " zones)" + tempSuffix;
                _readerHealthPill.BackColor = _bridge.ReaderTempCelsius >= 65.0 ? StationTheme.WarnAmberBg : StationTheme.ReadyGreenBg;
                _readerHealthPill.ForeColor = _bridge.ReaderTempCelsius >= 65.0 ? StationTheme.WarnAmberText : StationTheme.ReadyGreenText;
            }

            if (_raceSummary.Online)
            {
                _hubHealthPill.Text = "Local Hub: Ready";
                _hubHealthPill.BackColor = StationTheme.ReadyGreenBg;
                _hubHealthPill.ForeColor = StationTheme.ReadyGreenText;
            }
            else
            {
                _hubHealthPill.Text = "Local Hub: Off (Click to start)";
                _hubHealthPill.BackColor = StationTheme.ErrorRedBg;
                _hubHealthPill.ForeColor = StationTheme.ErrorRedText;
            }

            if (pending == 0 && failed == 0)
            {
                _backupHealthPill.Text = "Backups: Safe";
                _backupHealthPill.BackColor = StationTheme.ReadyGreenBg;
                _backupHealthPill.ForeColor = StationTheme.ReadyGreenText;
            }
            else
            {
                _backupHealthPill.Text = "Backups: " + pending.ToString("N0") + " waiting";
                _backupHealthPill.BackColor = StationTheme.WarnAmberBg;
                _backupHealthPill.ForeColor = StationTheme.WarnAmberText;
            }
        }

        private void PaintRecentDetections()
        {
            RecentDetectionRow[] snapshot;
            lock (_recentLock)
            {
                snapshot = new RecentDetectionRow[_recentCount];
                for (var i = 0; i < _recentCount; i++)
                {
                    var idx = (_recentHead - 1 - i + _recentRows.Length) % _recentRows.Length;
                    snapshot[i] = _recentRows[idx];
                }
            }
            _recentDetectionsList.BeginUpdate();
            _recentDetectionsList.Items.Clear();
            foreach (var r in snapshot)
            {
                var item = new ListViewItem(r.TimeText);
                item.SubItems.Add(r.EpcText);
                item.SubItems.Add(r.ZoneText);
                item.SubItems.Add(r.StatusText);
                _recentDetectionsList.Items.Add(item);
            }
            _recentDetectionsList.EndUpdate();
        }

        private void PaintTestChipLiveMetrics()
        {
            var nowTicks = Stopwatch.GetTimestamp();
            for (var ant = 1; ant <= 8; ant++)
            {
                var lbl = _testZoneRssiLabels[ant];
                if (lbl == null) continue;
                var hitTick = Volatile.Read(ref _antennaLastHitTicks[ant]);
                var rssi = Volatile.Read(ref _antennaLastRssi[ant]);
                var ago = hitTick > 0 ? (nowTicks - hitTick) / (double)Stopwatch.Frequency : 999.0;
                if (ago < 3.0 && rssi < 0)
                {
                    lbl.Text = "DETECTED · " + rssi + " dBm (Geiger " + StationAudioEngine.ComputeGeigerIntervalMs(rssi) + "ms)";
                    lbl.ForeColor = StationTheme.ReadyGreenText;
                }
                else
                {
                    lbl.Text = hitTick > 0 ? ("Last read " + (int)Math.Min(999, ago) + "s ago") : "Waiting for signal";
                    lbl.ForeColor = StationTheme.TextMuted;
                }
            }

            var left = Volatile.Read(ref _lastLeftRssi);
            var right = Volatile.Read(ref _lastRightRssi);
            if (left < 0 && right < 0)
            {
                var diff = Math.Abs(left - right);
                if (diff <= 4)
                {
                    _balanceVerdictLabel.Text = "Left (" + left + " dBm) and Right (" + right + " dBm) beams are evenly balanced.";
                    _balanceVerdictLabel.ForeColor = StationTheme.ReadyGreenText;
                }
                else
                {
                    var weaker = left < right ? "Left" : "Right";
                    _balanceVerdictLabel.Text = weaker + " beam is " + diff + " dB weaker (" + left + " vs " + right + " dBm). Angle it slightly inward or check its cable.";
                    _balanceVerdictLabel.ForeColor = StationTheme.WarnAmberText;
                }
            }

            var preOk = _lastPreSeqTick > 0 && (nowTicks - _lastPreSeqTick) / (double)Stopwatch.Frequency < 10.0;
            var matOk = _lastMatSeqTick > 0 && (nowTicks - _lastMatSeqTick) / (double)Stopwatch.Frequency < 10.0;
            var postOk = _lastPostSeqTick > 0 && (nowTicks - _lastPostSeqTick) / (double)Stopwatch.Frequency < 10.0;
            _sequenceCheckLabel.Text =
                "Sequence Check: [" + (preOk ? "OK" : "  ") + "] Before Line  ->  [" + (matOk ? "OK" : "  ") + "] Finish Mat  ->  [" + (postOk ? "OK" : "  ") + "] After Line";
            _sequenceCheckLabel.ForeColor = (preOk && matOk && postOk) ? StationTheme.ReadyGreenText : StationTheme.TextPrimary;
        }

        private void PaintSettingsTelemetryAndLogs()
        {
            var t = _bridge.GetResourceTelemetry();
            var coreText = t.AssignedCoreMask > 0
                ? ("Pinned mask 0x" + t.AssignedCoreMask.ToString("X") + " (" + t.PinnedThreadsCount + " threads / " + t.LogicalCores + " cores)")
                : ("OS shared (" + t.LogicalCores + " logical cores)");
            var tempText = t.ReaderTempCelsius > 0 ? (" · Reader " + Math.Round(t.ReaderTempCelsius) + "C") : "";
            _resourceTelemetryLabel.Text =
                "Tier: " + t.ActiveTier +
                " · CPU: " + coreText +
                " · Ring: " + t.IngestRingOccupancy + "/" + t.IngestRingCapacity + " (" + t.IngestRingDrops + " drops)" +
                " · RAM: " + t.ManagedMemoryMb + "/" + t.MaxMemoryCapMb + " MB (Free " + t.SystemFreeMemoryMb + " MB)" +
                " · GC: " + t.GcLatencyMode +
                " · Rate: " + t.RawReadsPerSecond + " reads/s" + tempText;

            if (_localConsoleProcess != null && !_localConsoleProcess.HasExited)
            {
                try
                {
                    var uptime = TimeSpan.FromSeconds((Stopwatch.GetTimestamp() - _lastServerStartTick) / (double)Stopwatch.Frequency);
                    var ramMb = _localConsoleProcess.WorkingSet64 / (1024 * 1024);
                    _serverProcessStatsLabel.Text = "Hub PID " + _localConsoleProcess.Id + " · " + ramMb + " MB · Up " + uptime.ToString(@"hh\:mm\:ss");
                }
                catch { }
            }
            else
            {
                _serverProcessStatsLabel.Text = _raceSummary.Online ? "External Hub online on :3000" : "Local Hub stopped";
            }

            var ver = Interlocked.Read(ref _logRingVersion);
            if (ver != _renderedLogVersion)
            {
                _renderedLogVersion = ver;
                var errorsOnly = _errorsOnlyLogCheck.Checked;
                var lines = new List<string>(MaxCircularLogLines);
                lock (_logRingLock)
                {
                    var start = (_logRingHead - _logRingCount + MaxCircularLogLines) % MaxCircularLogLines;
                    for (var i = 0; i < _logRingCount; i++)
                    {
                        var entry = _logRing[(start + i) % MaxCircularLogLines];
                        if (entry != null && (!errorsOnly || entry.IsErrorOrWarning))
                            lines.Add(entry.Text);
                    }
                }
                _settingsLogBox.Text = string.Join(Environment.NewLine, lines);
                _settingsLogBox.SelectionStart = _settingsLogBox.TextLength;
                _settingsLogBox.ScrollToCaret();
            }
        }

        // ========== BRIDGE EVENT HANDLERS (OFF UI THREAD, ZERO BLOCKING) ==========
        private void BridgeOnTagRead(object sender, TagReadEventArgs args)
        {
            var r = args.Read;
            if (r.Antenna >= 1 && r.Antenna <= 8)
            {
                Interlocked.Increment(ref _antennaScanCounts[r.Antenna]);
                if (r.PeakRssi < 0) Volatile.Write(ref _antennaLastRssi[r.Antenna], r.PeakRssi);
                Volatile.Write(ref _antennaLastHitTicks[r.Antenna], Stopwatch.GetTimestamp());
            }
            var shortTime = r.Timestamp != null && r.Timestamp.Length >= 23 ? r.Timestamp.Substring(11, 12) : DateTime.Now.ToString("HH:mm:ss.fff");
            var shortEpc = r.Epc != null && r.Epc.Length > 14 ? ("..." + r.Epc.Substring(r.Epc.Length - 12)) : (r.Epc ?? "");
            lock (_recentLock)
            {
                _recentRows[_recentHead] = new RecentDetectionRow
                {
                    TimeText = shortTime,
                    EpcText = shortEpc,
                    ZoneText = ChuteZoneMapper.FriendlyLabel(r.Antenna),
                    StatusText = r.CrossingMethod == "mat-peak" ? "Mat Peak" : "Captured"
                };
                _recentHead = (_recentHead + 1) % _recentRows.Length;
                if (_recentCount < _recentRows.Length) _recentCount++;
                Interlocked.Increment(ref _recentVersion);
            }
        }

        private void BridgeOnTestChipRead(object sender, TestChipReadEventArgs args)
        {
            var ant = args.Antenna;
            var now = Stopwatch.GetTimestamp();
            if (ant >= 1 && ant <= 8)
            {
                Volatile.Write(ref _antennaLastRssi[ant], args.Rssi);
                Volatile.Write(ref _antennaLastHitTicks[ant], now);
            }
            if (ant == 1 || ant == 3) Volatile.Write(ref _lastLeftRssi, args.Rssi);
            if (ant == 2 || ant == 4) Volatile.Write(ref _lastRightRssi, args.Rssi);
            if (ChuteZoneMapper.IsPreLine(ant)) Volatile.Write(ref _lastPreSeqTick, now);
            else if (ChuteZoneMapper.IsGroundMat(ant)) Volatile.Write(ref _lastMatSeqTick, now);
            else if (ChuteZoneMapper.IsPostLine(ant)) Volatile.Write(ref _lastPostSeqTick, now);

            lock (_testCalLock)
            {
                if (_capturingStrongestChip && now <= _captureStrongestEndTick)
                {
                    int existing;
                    if (!_scanStrongestRssi.TryGetValue(args.Epc, out existing) || args.Rssi > existing)
                        _scanStrongestRssi[args.Epc] = args.Rssi;
                }
            }

            // Play stereo tone only when in AlignmentTest mode (and respect locked chip if one is locked)
            if (_bridge.OperatingMode == BridgeOperatingMode.AlignmentTest)
            {
                var locked = _bridge.LockedTestChipEpc;
                if (string.IsNullOrEmpty(locked) || string.Equals(locked, args.Epc, StringComparison.Ordinal))
                {
                    _audio.PlayZoneTone(ant, args.Rssi, false);
                }
            }
        }

        private void BridgeOnLogReceived(object sender, BridgeLogEventArgs args)
        {
            if (args.Category == BridgeLogCategory.Delivery)
            {
                var n = ExtractFirstInt(args.Message, 1);
                Interlocked.Add(ref _totalDeliveredCount, n);
            }
            if (args.IsError) Interlocked.Increment(ref _totalErrorsCount);
            AddLog(args.Message, args.IsError, args.Category, args.Antenna);
        }

        private void BridgeOnHealthChanged(object sender, BridgeHealthEventArgs args)
        {
            _lastBridgeHealth = args.State;
            _lastBridgeHealthDetail = args.Detail;
        }

        private void AddLog(string message, bool isError, BridgeLogCategory? category = null, int antenna = 0)
        {
            var cat = category ?? (isError ? BridgeLogCategory.Error : BridgeLogCategory.System);
            var line = "[" + DateTime.Now.ToString("HH:mm:ss") + "] [" + cat + "] " + message;
            var isErrOrWarn = isError || cat == BridgeLogCategory.Error || cat == BridgeLogCategory.Warning;
            lock (_logRingLock)
            {
                _logRing[_logRingHead] = new CircularLogItem { Text = line, IsErrorOrWarning = isErrOrWarn };
                _logRingHead = (_logRingHead + 1) % MaxCircularLogLines;
                if (_logRingCount < MaxCircularLogLines) _logRingCount++;
                Interlocked.Increment(ref _logRingVersion);
            }
        }

        // ========== RICH RACE SUMMARY POLLING ==========
        private async Task PollRaceSummaryAsync()
        {
            if (_healthPollInFlight || IsDisposed || Disposing) return;
            _healthPollInFlight = true;
            try
            {
                var next = await FetchRaceSummaryAsync();
                if (IsDisposed || Disposing) return;
                var prevRaceId = _lastKnownBoundRaceId;
                _raceSummary = next;
                if (!string.IsNullOrWhiteSpace(next.RaceId))
                {
                    _lastKnownBoundRaceId = next.RaceId;
                    if (!string.Equals(prevRaceId, next.RaceId, StringComparison.Ordinal))
                    {
                        // Wake SendLoop in <20ms whenever a race gets bound!
                        _bridge.WakeSendLoopImmediate();
                    }
                }
                ApplyRaceSummaryToHomeUi(next);
            }
            finally
            {
                _healthPollInFlight = false;
            }
        }

        private async Task<RaceSummaryState> FetchRaceSummaryAsync()
        {
            var state = new RaceSummaryState();
            try
            {
                using (var hRes = await HealthHttpClient.GetAsync("http://127.0.0.1:3000/api/health"))
                {
                    if (!hRes.IsSuccessStatusCode) return state;
                    var body = await hRes.Content.ReadAsStringAsync();
                    if (body.IndexOf("racepulse-lan-hub", StringComparison.OrdinalIgnoreCase) < 0) return state;
                    var map = GetThreadJson().Deserialize<Dictionary<string, object>>(body);
                    state.Online = true;
                    state.BridgeKeyLoaded = map != null && map.ContainsKey("bridgeKeyLoaded") && Convert.ToBoolean(map["bridgeKeyLoaded"]);
                    state.BridgeConfigured = map != null && map.ContainsKey("bridgeConfigured") && Convert.ToBoolean(map["bridgeConfigured"]);
                    state.RaceId = map != null && map.ContainsKey("bridgeRaceId") && map["bridgeRaceId"] != null ? map["bridgeRaceId"].ToString() : "";
                }

                var key = _bridgeKeyBox.Text.Trim();
                if (key.Length >= 32)
                {
                    using (var req = new HttpRequestMessage(HttpMethod.Get, "http://127.0.0.1:3000/api/bridge/race-summary"))
                    {
                        req.Headers.Add("X-RacePulse-Bridge-Key", key);
                        using (var sRes = await HealthHttpClient.SendAsync(req))
                        {
                            if (sRes.IsSuccessStatusCode)
                            {
                                var sBody = await sRes.Content.ReadAsStringAsync();
                                var sm = GetThreadJson().Deserialize<Dictionary<string, object>>(sBody);
                                if (sm != null)
                                {
                                    if (sm.ContainsKey("raceId") && sm["raceId"] != null) state.RaceId = Convert.ToString(sm["raceId"]);
                                    if (sm.ContainsKey("raceName") && sm["raceName"] != null) state.RaceName = Convert.ToString(sm["raceName"]);
                                    if (sm.ContainsKey("status") && sm["status"] != null) state.Status = Convert.ToString(sm["status"]);
                                    if (sm.ContainsKey("activeCheckpoint") && sm["activeCheckpoint"] != null) state.ActiveCheckpoint = Convert.ToString(sm["activeCheckpoint"]);
                                    if (sm.ContainsKey("operatorLabel") && sm["operatorLabel"] != null) state.OperatorLabel = Convert.ToString(sm["operatorLabel"]);
                                    if (sm.ContainsKey("localRfidEventsCount")) state.LocalRfidEventsCount = Convert.ToInt32(sm["localRfidEventsCount"]);
                                    if (sm.ContainsKey("localChipReadsCount")) state.LocalChipReadsCount = Convert.ToInt32(sm["localChipReadsCount"]);

                                    if (sm.ContainsKey("counts") && sm["counts"] is Dictionary<string, object> counts)
                                    {
                                        if (counts.ContainsKey("registered")) state.Registered = Convert.ToInt32(counts["registered"]);
                                        if (counts.ContainsKey("checkedIn")) state.CheckedIn = Convert.ToInt32(counts["checkedIn"]);
                                        if (counts.ContainsKey("started")) state.Started = Convert.ToInt32(counts["started"]);
                                        if (counts.ContainsKey("onCourse")) state.OnCourse = Convert.ToInt32(counts["onCourse"]);
                                        if (counts.ContainsKey("finished")) state.Finished = Convert.ToInt32(counts["finished"]);
                                        if (counts.ContainsKey("flagged")) state.Flagged = Convert.ToInt32(counts["flagged"]);
                                    }
                                    if (sm.ContainsKey("waveClocks") && sm["waveClocks"] is object[] clocks)
                                    {
                                        foreach (var item in clocks)
                                        {
                                            var cm = item as Dictionary<string, object>;
                                            if (cm == null) continue;
                                            state.WaveClocks.Add(new RaceWaveClockSummary
                                            {
                                                Label = cm.ContainsKey("label") ? Convert.ToString(cm["label"]) : "",
                                                State = cm.ContainsKey("state") ? Convert.ToString(cm["state"]) : "standby",
                                                ElapsedLabel = cm.ContainsKey("elapsedLabel") ? Convert.ToString(cm["elapsedLabel"]) : "00:00:00"
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            catch
            {
                // Ignore transient local polling errors.
            }
            return state;
        }

        private void ApplyRaceSummaryToHomeUi(RaceSummaryState s)
        {
            if (string.IsNullOrWhiteSpace(s.RaceId))
            {
                _raceNameLabel.Text = s.Online ? "Open a race in Timing Console" : "Start Local Hub or Open Timing Console";
                _raceStatusPill.Text = s.Online ? "READY TO PAIR" : "HUB OFFLINE";
                _raceStatusPill.BackColor = StationTheme.StandbySlateBg;
                _raceStatusPill.ForeColor = StationTheme.StandbySlateText;
                _raceCheckpointLabel.Text = "Checkpoint: Waiting for Timing Console";
                _raceWavesLabel.Text = "Wave Clocks: None active";
                _raceCountsLabel.Text = "Runners: Open a race in your browser to sync counts";
                _raceIdCopyLink.Text = "Internal ID: unbound";
                return;
            }

            _raceNameLabel.Text = !string.IsNullOrWhiteSpace(s.RaceName) ? s.RaceName : "Active Race Connected";
            var st = (s.Status ?? "setup").ToLowerInvariant();
            if (st == "live")
            {
                _raceStatusPill.Text = "LIVE · WAVES RUNNING";
                _raceStatusPill.BackColor = StationTheme.ReadyGreenBg;
                _raceStatusPill.ForeColor = StationTheme.ReadyGreenText;
            }
            else if (st == "completed")
            {
                _raceStatusPill.Text = "COMPLETED";
                _raceStatusPill.BackColor = StationTheme.TestBlueBg;
                _raceStatusPill.ForeColor = StationTheme.TestBlueText;
            }
            else
            {
                _raceStatusPill.Text = "SETUP · READY";
                _raceStatusPill.BackColor = StationTheme.WarnAmberBg;
                _raceStatusPill.ForeColor = StationTheme.WarnAmberText;
            }

            var cp = !string.IsNullOrWhiteSpace(s.ActiveCheckpoint) ? s.ActiveCheckpoint : "Auto-bound by Timing Console";
            var op = !string.IsNullOrWhiteSpace(s.OperatorLabel) ? (" · Operator: " + s.OperatorLabel) : "";
            _raceCheckpointLabel.Text = "Checkpoint: " + cp + op;
            _raceWavesLabel.Text = s.WaveClocks.Count > 0
                ? "Wave Clocks: " + string.Join(" | ", s.WaveClocks.Select(w => w.Label + " " + w.State.ToUpperInvariant() + " " + w.ElapsedLabel))
                : "Wave Clocks: No waves started yet";
            _raceCountsLabel.Text = "Runners: " + s.Registered + " Registered · " + s.Started + " Started · " + s.OnCourse + " On Course · " + s.Finished + " Finished · " + s.Flagged + " Flagged";
            _raceIdCopyLink.Text = "Internal ID: " + s.RaceId + " (click to copy)";
        }

        // ========== CONFIG & RESOURCE MANAGEMENT ==========
        private void LoadSettings()
        {
            _applyingConfig = true;
            try
            {
                BridgeConfig config = null;
                var source = File.Exists(SettingsPath) ? SettingsPath : (File.Exists(LegacySettingsPath) ? LegacySettingsPath : null);
                if (source != null)
                {
                    try { config = GetThreadJson().Deserialize<BridgeConfig>(File.ReadAllText(source)); }
                    catch { config = null; }
                }
                if (config == null) config = new BridgeConfig();
                if (string.IsNullOrWhiteSpace(config.BridgeKey) || config.BridgeKey.Length < 32)
                    config.BridgeKey = BridgeConfig.GenerateSecureBridgeKey();

                ApplyConfig(config);
                SaveSettings(config);
            }
            finally
            {
                _applyingConfig = false;
            }
        }

        private void ApplyConfig(BridgeConfig config)
        {
            _applyingConfig = true;
            try
            {
                _readerIp.Text = config.ReaderIp ?? "192.168.0.128";
                _readerPort.Value = Math.Max(1, Math.Min(65535, config.ReaderPort > 0 ? config.ReaderPort : 1969));
                _endpoint.Text = config.RacePulseEndpoint ?? "http://127.0.0.1:3000/api/rfid-events";
                _dedupe.Value = Math.Max(250, Math.Min(60000, config.DedupeMilliseconds >= 250 ? config.DedupeMilliseconds : 4000));
                _dedupeAcrossAntennas.Checked = config.DedupeAcrossAntennas;
                _raceId.Text = config.RaceId ?? "";
                _bridgeKeyBox.Text = config.BridgeKey ?? "";
                _spoolDirectory = config.SpoolDirectory ?? "";
                _usbFolderInput.Text = config.UsbMirrorDirectory ?? "";
                _crossingWindowEnabled = config.CrossingWindowEnabled;
                _crossingWindowMs = config.CrossingWindowMs >= 150 && config.CrossingWindowMs <= 500 ? config.CrossingWindowMs : 300;

                var selectedAnts = new HashSet<int>(config.Antennas ?? new[] { 1, 2 });
                for (var i = 0; i < 8; i++) _antennas.SetItemChecked(i, selectedAnts.Contains(i + 1));

                _resourceModeCombo.SelectedIndex = config.ResourceMode == ResourceAllocationMode.MaxPerformance ? 1
                    : config.ResourceMode == ResourceAllocationMode.OsDefault ? 2 : 0;
                _autoCoreCheck.Checked = config.AutoCoreAllocation;
                _autoMemoryCheck.Checked = config.AutoMemoryAllocation;
                _maxMemoryCapCombo.SelectedIndex = config.MaxMemoryCapMb <= 256 ? 0
                    : config.MaxMemoryCapMb <= 512 ? 1
                    : config.MaxMemoryCapMb <= 1024 ? 2 : 3;

                _roleSubtitle.Text = config.StationProfile == "start-burst" ? "Start Line + Mat Station"
                    : config.StationProfile == "checkin-desk" ? "Check-In Desk Station"
                    : "Finish Line Station";

                _bridge.SetLockedTestChip(config.LockedTestChipEpc);
                _bridge.SetCrossingWindowEnabled(_crossingWindowEnabled, _crossingWindowMs, Math.Max(600, _crossingWindowMs * 2));
                _bridge.ApplyResourceConfig(config.ResourceMode, config.AutoCoreAllocation, config.AutoMemoryAllocation, config.MaxMemoryCapMb);
                RefreshLockedChipUi();
                RefreshModeControls(_bridge.IsRunning ? _bridge.OperatingMode : BridgeOperatingMode.Standby);
            }
            finally
            {
                _applyingConfig = false;
            }
        }

        private BridgeConfig ReadConfig()
        {
            var capMb = _maxMemoryCapCombo.SelectedIndex == 0 ? 256
                : _maxMemoryCapCombo.SelectedIndex == 2 ? 1024
                : _maxMemoryCapCombo.SelectedIndex == 3 ? 2048 : 512;
            var resMode = _resourceModeCombo.SelectedIndex == 1 ? ResourceAllocationMode.MaxPerformance
                : _resourceModeCombo.SelectedIndex == 2 ? ResourceAllocationMode.OsDefault : ResourceAllocationMode.Auto;
            var profile = _stationProfile.SelectedIndex == 2 ? "start-burst"
                : _stationProfile.SelectedIndex == 3 ? "checkin-desk"
                : _stationProfile.SelectedIndex == 1 ? "finish-crossfire-mat" : "finish-standard";
            return new BridgeConfig
            {
                ReaderIp = _readerIp.Text.Trim(),
                ReaderPort = (int)_readerPort.Value,
                Antennas = GetSelectedAntennas(),
                RacePulseEndpoint = _endpoint.Text.Trim(),
                DedupeMilliseconds = (int)_dedupe.Value,
                DedupeAcrossAntennas = _dedupeAcrossAntennas.Checked,
                StationProfile = profile,
                BridgeKey = _bridgeKeyBox.Text.Trim(),
                RaceId = _raceId.Text.Trim(),
                SpoolDirectory = _spoolDirectory,
                UsbMirrorDirectory = _usbFolderInput.Text.Trim(),
                CrossingWindowEnabled = _crossingWindowEnabled,
                CrossingWindowMs = _crossingWindowMs,
                CrossingWindowMaxMs = Math.Max(600, _crossingWindowMs * 2),
                LockedTestChipEpc = _bridge.LockedTestChipEpc,
                ResourceMode = resMode,
                AutoCoreAllocation = _autoCoreCheck.Checked,
                AutoMemoryAllocation = _autoMemoryCheck.Checked,
                MaxMemoryCapMb = capMb
            };
        }

        private int[] GetSelectedAntennas()
        {
            var list = new List<int>(8);
            for (var i = 0; i < _antennas.Items.Count; i++)
            {
                if (_antennas.GetItemChecked(i)) list.Add(i + 1);
            }
            if (list.Count == 0) list.Add(1);
            return list.ToArray();
        }

        private void SaveSettings(BridgeConfig config)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(SettingsPath));
                File.WriteAllText(SettingsPath, GetThreadJson().Serialize(config));
            }
            catch (Exception ex)
            {
                AddLog("Could not save settings: " + ex.Message, true);
            }
        }

        private void OnResourceSettingsChanged()
        {
            if (_applyingConfig) return;
            var cfg = ReadConfig();
            SaveSettings(cfg);
            _bridge.ApplyResourceConfig(cfg.ResourceMode, cfg.AutoCoreAllocation, cfg.AutoMemoryAllocation, cfg.MaxMemoryCapMb);
        }

        private void ApplyStationProfileSelection()
        {
            if (_applyingConfig) return;
            if (_stationProfile.SelectedIndex == 0)
            {
                SetAntennasChecked(new[] { 1, 2 });
                _dedupe.Value = 4000;
                _roleSubtitle.Text = "Finish Line Station";
            }
            else if (_stationProfile.SelectedIndex == 1)
            {
                SetAntennasChecked(new[] { 1, 2, 3, 4, 5, 6, 7, 8 });
                _dedupe.Value = 4000;
                _roleSubtitle.Text = "Finish Line Cross-Fire + Mat";
            }
            else if (_stationProfile.SelectedIndex == 2)
            {
                SetAntennasChecked(new[] { 1, 2, 3, 4 });
                _dedupe.Value = 750;
                _roleSubtitle.Text = "Start Line + Mat Station";
            }
            else if (_stationProfile.SelectedIndex == 3)
            {
                SetAntennasChecked(new[] { 1 });
                _dedupe.Value = 2000;
                _roleSubtitle.Text = "Check-In Desk Station";
            }
            SaveSettings(ReadConfig());
        }

        private void SetAntennasChecked(int[] ants)
        {
            var set = new HashSet<int>(ants);
            for (var i = 0; i < 8; i++) _antennas.SetItemChecked(i, set.Contains(i + 1));
        }

        // ========== HARDWARE, RECOVERY & LOCAL SERVER ACTIONS ==========
        private async Task TestReaderAsync()
        {
            _testReaderBtn.Enabled = false;
            try
            {
                var config = ReadConfig();
                SaveSettings(config);
                var result = await Task.Run(() => _bridge.TestConnection(config));
                AddLog(result.Message, !result.Success, result.Success ? BridgeLogCategory.Reader : BridgeLogCategory.Error);
                MessageBox.Show(this, result.Message, result.Success ? "Reader Ready" : "Reader Check Failed", MessageBoxButtons.OK, result.Success ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
            }
            finally
            {
                if (!IsDisposed && !Disposing) _testReaderBtn.Enabled = true;
            }
        }

        private void OpenSetupPresetsDialog()
        {
            var config = ReadConfig();
            SaveSettings(config);
            using (var dlg = new SetupPresetsForm(config, _bridge, updated =>
            {
                ApplyConfig(updated);
                SaveSettings(updated);
            }))
            {
                dlg.ShowDialog(this);
            }
        }

        private void ChooseUsbMirrorFolder()
        {
            using (var dlg = new FolderBrowserDialog { Description = "Choose USB flash drive folder for automatic 5-second blackbox backups" })
            {
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                {
                    _usbFolderInput.Text = dlg.SelectedPath;
                    SaveSettings(ReadConfig());
                    _bridge.ForceUsbMirrorNow();
                    AddLog("USB auto-mirror set to " + dlg.SelectedPath, false);
                }
            }
        }

        private void OpenSpoolFolder()
        {
            try
            {
                var dir = _bridge.GetSpoolDirectoryPath(_spoolDirectory);
                Directory.CreateDirectory(dir);
                Process.Start(new ProcessStartInfo { FileName = dir, UseShellExecute = true });
            }
            catch (Exception ex) { AddLog("Could not open backup folder: " + ex.Message, true); }
        }

        private void ExportBackupCopy()
        {
            using (var dlg = new SaveFileDialog
            {
                Title = "Export Station Backup Copy",
                Filter = "NDJSON Backup (*.ndjson)|*.ndjson",
                FileName = "racepulse-station-backup-" + DateTime.Now.ToString("yyyyMMdd-HHmm") + ".ndjson"
            })
            {
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    var count = _bridge.ExportSpoolBackupCopy(_spoolDirectory, dlg.FileName, true);
                    AddLog("Exported " + count + " scan(s) to " + dlg.FileName, false);
                }
            }
        }

        private void ReplayDeadLetter()
        {
            var replayed = _bridge.ReplayDeadLetter(_spoolDirectory);
            AddLog(replayed > 0 ? ("Queued " + replayed + " failed scan(s) for retry.") : "No failed scans found.", false);
            _bridge.WakeSendLoopImmediate();
        }

        private async Task RefreshQueueCountsOnStartupAsync()
        {
            try
            {
                var counts = await Task.Run(() => _bridge.GetQueueCounts(_spoolDirectory));
                if (!IsDisposed && !Disposing) UpdateQueueButtons(counts.PendingCount, counts.DeadLetterCount);
            }
            catch { }
        }

        private void UpdateQueueButtons(int pending, int failed)
        {
            _replayDeadLetterBtn.Enabled = !_resettingQueue && !_flushingSpoolKeep && failed > 0;
            _flushSpoolKeepBtn.Enabled = _flushingSpoolKeep || (!_resettingQueue && !_bridge.IsRunning && (pending + failed) > 0);
            _flushSpoolKeepBtn.Text = _flushingSpoolKeep ? "Stop Sending" : "Send Queue (Keep Spool)";
            _resetQueueBtn.Enabled = !_resettingQueue && !_flushingSpoolKeep && (pending + failed) > 0;
        }

        private async Task FlushSpoolKeepAsync()
        {
            if (_flushingSpoolKeep)
            {
                _flushSpoolKeepCts?.Cancel();
                return;
            }
            var config = ReadConfig();
            SaveSettings(config);
            Uri uri;
            if (Uri.TryCreate(config.RacePulseEndpoint, UriKind.Absolute, out uri) && uri.IsLoopback)
                await StartLocalConsoleAsync(true);

            _flushingSpoolKeep = true;
            _flushSpoolKeepCts = new CancellationTokenSource();
            try
            {
                var result = await Task.Run(() => _bridge.FlushSpoolPreservingQueue(config, true, false, _flushSpoolKeepCts.Token));
                AddLog("Sent " + result.DeliveredCount + " of " + result.TotalCandidateCount + " spooled scan(s) (spool preserved).", false, BridgeLogCategory.Delivery);
            }
            finally
            {
                _flushingSpoolKeep = false;
                _flushSpoolKeepCts?.Dispose();
                _flushSpoolKeepCts = null;
            }
        }

        private async Task ResetQueueAsync()
        {
            if (_resettingQueue) return;
            var counts = await Task.Run(() => _bridge.GetQueueCounts(_spoolDirectory));
            if (counts.TotalCount == 0) return;

            using (var dlg = new ConfirmResetQueueDialog(counts.PendingCount, counts.DeadLetterCount))
            {
                if (dlg.ShowDialog(this) != DialogResult.OK) return;
            }
            _resettingQueue = true;
            try
            {
                await Task.Run(() => _bridge.ResetQueues(_spoolDirectory, true));
                AddLog("Cleared waiting queue. Daily Blackbox archive preserved.", false, BridgeLogCategory.Warning);
            }
            finally
            {
                _resettingQueue = false;
            }
        }

        private async Task<bool> StartLocalConsoleAsync(bool forceRestartIfMismatched = false)
        {
            if (IsDisposed || Disposing) return false;
            var bridgeKey = _bridgeKeyBox.Text.Trim();
            var raceId = _raceId.Text.Trim();

            if (_localConsoleProcess != null && !_localConsoleProcess.HasExited)
            {
                if (!forceRestartIfMismatched || (string.Equals(_runningConsoleBridgeKey, bridgeKey, StringComparison.Ordinal) && string.Equals(_runningConsoleRaceId, raceId, StringComparison.Ordinal)))
                    return true;
                StopLocalConsoleProcess();
            }

            LocalConsolePackage package;
            if (!LocalConsoleLocator.TryResolve(AppDomain.CurrentDomain.BaseDirectory, out package))
            {
                AddLog("Local RacePulse server bundle not found. Run npm run build first.", true);
                return false;
            }

            if (IsLocalPortInUse(3000))
            {
                var summary = await FetchRaceSummaryAsync();
                if (summary.Online && summary.BridgeKeyLoaded && !forceRestartIfMismatched) return true;
                if (summary.Online && package.IsBundledRuntime) StopOrphanedLocalConsole(package.NodePath);
            }

            try
            {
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
                info.EnvironmentVariables["UV_THREADPOOL_SIZE"] = Math.Max(8, Environment.ProcessorCount).ToString(CultureInfo.InvariantCulture);
                info.EnvironmentVariables["NODE_OPTIONS"] = "--max-old-space-size=4096";
                var dataDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RacePulseTimingStation", "data");
                Directory.CreateDirectory(dataDirectory);
                info.EnvironmentVariables["RACEPULSE_DATA_DIR"] = dataDirectory;
                info.EnvironmentVariables["RACEPULSE_BRIDGE_SPOOL_DIR"] = _bridge.GetSpoolDirectoryPath(_spoolDirectory);
                if (!string.IsNullOrWhiteSpace(bridgeKey)) info.EnvironmentVariables["RACEPULSE_BRIDGE_KEY"] = bridgeKey;
                if (!string.IsNullOrWhiteSpace(raceId)) info.EnvironmentVariables["RACEPULSE_BRIDGE_RACE_ID"] = raceId;

                _intentionalServerStop = false;
                _lastServerStartTick = Stopwatch.GetTimestamp();
                _runningConsoleBridgeKey = bridgeKey;
                _runningConsoleRaceId = raceId;
                var proc = new Process { StartInfo = info, EnableRaisingEvents = true };
                proc.OutputDataReceived += (s, a) => { if (!string.IsNullOrWhiteSpace(a.Data)) AddLog(a.Data.Trim(), false, BridgeLogCategory.Server); };
                proc.ErrorDataReceived += (s, a) => { if (!string.IsNullOrWhiteSpace(a.Data)) AddLog(a.Data.Trim(), true, BridgeLogCategory.Error); };
                proc.Exited += (s, a) =>
                {
                    if (!_intentionalServerStop && !IsDisposed && !Disposing)
                        SafeUi(() => { _ = HandleUnexpectedServerExitAsync(proc); });
                };
                _localConsoleProcess = proc;
                proc.Start();
                try { proc.PriorityClass = ProcessPriorityClass.AboveNormal; } catch { }
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();

                for (var attempt = 0; attempt < 25; attempt++)
                {
                    if (IsDisposed || Disposing || _localConsoleProcess == null || _localConsoleProcess.HasExited) return false;
                    var s = await FetchRaceSummaryAsync();
                    if (s.Online)
                    {
                        _raceSummary = s;
                        ApplyRaceSummaryToHomeUi(s);
                        return true;
                    }
                    await Task.Delay(200);
                }
                return true;
            }
            catch (Exception ex)
            {
                AddLog("Could not start Local Hub: " + ex.Message, true);
                return false;
            }
        }

        private async Task HandleUnexpectedServerExitAsync(Process exitedProc)
        {
            if (_intentionalServerStop || IsDisposed || Disposing || _serverRestartPending) return;
            if (_localConsoleProcess != null && !ReferenceEquals(_localConsoleProcess, exitedProc) && !_localConsoleProcess.HasExited) return;
            if ((Stopwatch.GetTimestamp() - _lastServerStartTick) / (double)Stopwatch.Frequency >= 60.0) _unexpectedServerExitCount = 0;
            _unexpectedServerExitCount++;
            if (_unexpectedServerExitCount > 5) return;

            _serverRestartPending = true;
            try
            {
                await Task.Delay(1500);
                if (!_intentionalServerStop && !IsDisposed && !Disposing) await StartLocalConsoleAsync(false);
            }
            finally { _serverRestartPending = false; }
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
                    if (!_localConsoleProcess.WaitForExit(1500)) _localConsoleProcess.Kill();
                }
            }
            catch { }
            finally
            {
                try { _localConsoleProcess.Dispose(); } catch { }
                _localConsoleProcess = null;
            }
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
                    }
                }
                catch { }
            }
        }

        private async Task OpenTimingConsoleAsync()
        {
            await StartLocalConsoleAsync(false);
            try { Process.Start(new ProcessStartInfo { FileName = "http://127.0.0.1:3000", UseShellExecute = true }); }
            catch (Exception ex) { AddLog("Could not open browser: " + ex.Message, true); }
        }

        private string DescribeReaderFix()
        {
            if (!_bridge.IsRunning)
                return "Reader is in Standby. Click Test Chip to align antennas or Live Race to begin capturing official crossings.";
            return string.IsNullOrWhiteSpace(_lastBridgeHealthDetail)
                ? "Timing reader is connected and listening."
                : _lastBridgeHealthDetail;
        }

        private void ShowHealthHelp(string title, string message)
        {
            MessageBox.Show(this, message, title, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        private static bool IsLocalPortInUse(int port)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    var ar = client.BeginConnect("127.0.0.1", port, null, null);
                    var ok = ar.AsyncWaitHandle.WaitOne(250);
                    if (ok && client.Connected) { client.EndConnect(ar); return true; }
                }
            }
            catch { }
            return false;
        }

        private static int ExtractFirstInt(string text, int fallback)
        {
            if (string.IsNullOrWhiteSpace(text)) return fallback;
            var digits = new string(text.SkipWhile(c => !char.IsDigit(c)).TakeWhile(char.IsDigit).ToArray());
            int val;
            return int.TryParse(digits, out val) && val > 0 ? val : fallback;
        }

        private void SafeSetClipboardText(string text)
        {
            try { if (!string.IsNullOrEmpty(text)) Clipboard.SetText(text); } catch { }
        }

        private void SafeUi(Action action)
        {
            if (IsDisposed || Disposing || !IsHandleCreated) return;
            if (InvokeRequired) BeginInvoke(action);
            else action();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            _uiRefreshTimer.Stop();
            _crossingDialog?.Close();
            _bridge.Stop();
            StopLocalConsoleProcess();
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _uiRefreshTimer.Dispose();
                _audio.Dispose();
                _bridge.Dispose();
                _toolTip.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
