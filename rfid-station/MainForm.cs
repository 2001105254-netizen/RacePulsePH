using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using RacePulseRfidBridge;

namespace RacePulseTimingStation
{
    internal sealed class MainForm : Form
    {
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly RfidBridgeService _bridge = new RfidBridgeService();
        private readonly Dictionary<int, Label> _antennaStatus = new Dictionary<int, Label>();
        private readonly Dictionary<int, int> _antennaReadCounts = new Dictionary<int, int>();
        private readonly ConcurrentDictionary<int, int> _pendingAntennaIncrements = new ConcurrentDictionary<int, int>();
        private readonly ConcurrentQueue<string> _pendingLogLines = new ConcurrentQueue<string>();
        private readonly Timer _uiRefreshTimer = new Timer();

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
        private readonly ListBox _logs = new ListBox();
        private readonly Button _testButton = new Button();
        private readonly Button _startBridgeButton = new Button();
        private readonly Button _stopBridgeButton = new Button();
        private readonly Button _clearDedupeButton = new Button();
        private readonly Button _replayDeadLetterButton = new Button();
        private readonly Button _startConsoleButton = new Button();
        private readonly Button _openConsoleButton = new Button();
        private Process _localConsoleProcess;
        private string _spoolDirectory = "";
        private bool _applyingPreset;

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
            _clearDedupeButton.Enabled = false;
            _replayDeadLetterButton.Enabled = false;
            _testButton.Click += async (sender, args) => await TestReaderAsync();
            _startBridgeButton.Click += async (sender, args) => await StartBridgeAsync();
            _stopBridgeButton.Click += (sender, args) => StopBridge();
            _clearDedupeButton.Click += (sender, args) => _bridge.ResetDedupeCache();
            _replayDeadLetterButton.Click += (sender, args) => ReplayDeadLetter();
            actionFlow.Controls.Add(_testButton);
            actionFlow.Controls.Add(_startBridgeButton);
            actionFlow.Controls.Add(_stopBridgeButton);
            actionFlow.Controls.Add(_clearDedupeButton);
            actionFlow.Controls.Add(_replayDeadLetterButton);
            layout.Controls.Add(actionFlow, 0, 11);
            layout.SetColumnSpan(actionFlow, 2);
            return panel;
        }

        private Control BuildMonitorPanel()
        {
            var panel = NewPanel();
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(18), ColumnCount = 1, RowCount = 5 };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            panel.Controls.Add(layout);

            AddHeading(layout, "RACE DAY CONTROLS", 0);
            _bridgeStatus.AutoSize = true;
            _bridgeStatus.Padding = new Padding(12, 8, 12, 8);
            _bridgeStatus.Margin = new Padding(0, 0, 0, 12);
            layout.Controls.Add(_bridgeStatus, 0, 1);

            var consoleActions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 0, 0, 14) };
            ConfigureButton(_startConsoleButton, "Start local RacePulse", Color.FromArgb(62, 88, 154));
            ConfigureButton(_openConsoleButton, "Open Timing Console", Color.FromArgb(212, 62, 50));
            _startConsoleButton.Click += (sender, args) => StartLocalConsole();
            _openConsoleButton.Click += (sender, args) => OpenTimingConsole();
            consoleActions.Controls.Add(_startConsoleButton);
            consoleActions.Controls.Add(_openConsoleButton);
            layout.Controls.Add(consoleActions, 0, 2);

            var antennaGrid = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 0, 0, 14) };
            for (var antenna = 1; antenna <= 8; antenna++)
            {
                var card = new Label
                {
                    AutoSize = false,
                    Width = 92,
                    Height = 50,
                    Margin = new Padding(0, 0, 8, 8),
                    Padding = new Padding(8),
                    BorderStyle = BorderStyle.FixedSingle,
                    BackColor = Color.FromArgb(28, 28, 33),
                    ForeColor = Color.FromArgb(160, 160, 168),
                    Text = "ANT" + antenna + "\r\nWaiting"
                };
                _antennaStatus[antenna] = card;
                antennaGrid.Controls.Add(card);
            }
            layout.Controls.Add(antennaGrid, 0, 3);

            _logs.Dock = DockStyle.Fill;
            _logs.BackColor = Color.FromArgb(12, 12, 14);
            _logs.ForeColor = Color.FromArgb(224, 224, 228);
            _logs.BorderStyle = BorderStyle.FixedSingle;
            _logs.HorizontalScrollbar = true;
            layout.Controls.Add(_logs, 0, 4);
            return panel;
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
                if (sourcePath != null) config = _json.Deserialize<BridgeConfig>(File.ReadAllText(sourcePath));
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

        private void ApplyStationProfileSelection()
        {
            if (_applyingPreset) return;
            _applyingPreset = true;
            try
            {
                if (_stationProfile.SelectedIndex == 1)
                {
                    _dedupe.Value = 750;
                    _dedupeAcrossAntennas.Checked = true;
                    for (var index = 0; index < _antennas.Items.Count; index++)
                        _antennas.SetItemChecked(index, (int)_antennas.Items[index] <= 4);
                    AddLog("Applied Mass Start + Mat preset (750 ms dedupe, ANT1-ANT4).", false);
                }
                else if (_stationProfile.SelectedIndex == 0)
                {
                    _dedupe.Value = 4000;
                    _dedupeAcrossAntennas.Checked = true;
                    for (var index = 0; index < _antennas.Items.Count; index++)
                        _antennas.SetItemChecked(index, (int)_antennas.Items[index] <= 2);
                    AddLog("Applied Finish Line preset (4000 ms dedupe, ANT1-ANT2).", false);
                }
            }
            finally
            {
                _applyingPreset = false;
            }
        }

        private string SelectedStationProfileKey()
        {
            if (_stationProfile.SelectedIndex == 1) return "start-burst";
            if (_stationProfile.SelectedIndex == 0) return "finish-standard";
            return "custom";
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
                _stationProfile.SelectedIndex = profile == "start-burst" ? 1 : profile == "custom" ? 2 : 0;
                for (var index = 0; index < _antennas.Items.Count; index++)
                    _antennas.SetItemChecked(index, (config.Antennas ?? new int[0]).Contains((int)_antennas.Items[index]));
            }
            finally
            {
                _applyingPreset = false;
            }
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
            File.WriteAllText(tmpPath, _json.Serialize(config));
            File.Copy(tmpPath, SettingsPath, true);
            File.Delete(tmpPath);
            AddLog("Settings saved to user application data.", false);
        }

        private async Task TestReaderAsync()
        {
            try
            {
                var config = ReadConfig();
                SaveSettings(config);
                _testButton.Enabled = false;
                AddLog("Testing reader connection…", false);
                var result = await Task.Run(() => _bridge.TestConnection(config));
                AddLog(result.Message, !result.Success);
            }
            catch (Exception ex)
            {
                AddLog(ex.Message, true);
            }
            finally { _testButton.Enabled = true; }
        }

        private async Task StartBridgeAsync()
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
                _startBridgeButton.Enabled = false;
                _testButton.Enabled = false;
                AddLog("Starting RFID bridge…", false);
                await Task.Run(() => _bridge.Start(config));
                UpdateBridgeState(true);
            }
            catch (Exception ex)
            {
                AddLog(ex.Message, true);
                UpdateBridgeState(false);
            }
        }

        private void StopBridge()
        {
            _bridge.Stop();
            UpdateBridgeState(false);
        }

        private void ReplayDeadLetter()
        {
            var count = _bridge.ReplayDeadLetter();
            if (count == 0)
            {
                AddLog("No failed scans found in dead-letter spool.", false);
            }
            _replayDeadLetterButton.Enabled = _bridge.DeadLetterCount > 0;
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
            _replayDeadLetterButton.Enabled = _bridge.DeadLetterCount > 0;
        }

        private void BridgeOnHealthChanged(object sender, BridgeHealthEventArgs args)
        {
            SafeUi(() =>
            {
                _replayDeadLetterButton.Enabled = args.DeadLetterCount > 0;
                _replayDeadLetterButton.Text = args.DeadLetterCount > 0 ? "Replay failed (" + args.DeadLetterCount + ")" : "Replay failed";
                if (!_bridge.IsRunning && args.State == BridgeHealthState.Stopped)
                {
                    UpdateBridgeState(false);
                    return;
                }
                if (args.State == BridgeHealthState.AuthError || args.State == BridgeHealthState.EndpointError || args.State == BridgeHealthState.Reconnecting)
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

        private void StartLocalConsole()
        {
            if (_localConsoleProcess != null && !_localConsoleProcess.HasExited)
            {
                AddLog("Local RacePulse is already running.", false);
                return;
            }

            var baseDirectory = AppDomain.CurrentDomain.BaseDirectory;
            var nodePath = Path.Combine(baseDirectory, "runtime", "node.exe");
            var serverPath = Path.Combine(baseDirectory, "app", "server.cjs");
            if (!File.Exists(nodePath) || !File.Exists(serverPath))
            {
                AddLog("Local RacePulse package is missing. Re-run the Timing Station installer/package build.", true);
                return;
            }

            try
            {
                var info = new ProcessStartInfo
                {
                    FileName = nodePath,
                    Arguments = "\"" + serverPath + "\"",
                    WorkingDirectory = Path.GetDirectoryName(serverPath),
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                info.EnvironmentVariables["NODE_ENV"] = "production";
                var dataDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RacePulseTimingStation", "data");
                Directory.CreateDirectory(dataDirectory);
                info.EnvironmentVariables["RACEPULSE_DATA_DIR"] = dataDirectory;
                var bridgeKey = _bridgeKeyBox.Text.Trim();
                if (!string.IsNullOrWhiteSpace(bridgeKey))
                    info.EnvironmentVariables["RACEPULSE_BRIDGE_KEY"] = bridgeKey;
                if (!string.IsNullOrWhiteSpace(_raceId.Text))
                    info.EnvironmentVariables["RACEPULSE_BRIDGE_RACE_ID"] = _raceId.Text.Trim();
                _localConsoleProcess = new Process { StartInfo = info, EnableRaisingEvents = true };
                _localConsoleProcess.OutputDataReceived += (sender, args) => { if (!string.IsNullOrWhiteSpace(args.Data)) AddLog("RacePulse: " + args.Data, false); };
                _localConsoleProcess.ErrorDataReceived += (sender, args) => { if (!string.IsNullOrWhiteSpace(args.Data)) AddLog("RacePulse: " + args.Data, true); };
                _localConsoleProcess.Exited += (sender, args) => AddLog("Local RacePulse stopped.", true);
                _localConsoleProcess.Start();
                _localConsoleProcess.BeginOutputReadLine();
                _localConsoleProcess.BeginErrorReadLine();
                AddLog("Starting local RacePulse at http://127.0.0.1:3000…", false);
            }
            catch (Exception ex) { AddLog("Could not start local RacePulse: " + ex.Message, true); }
        }

        private void OpenTimingConsole()
        {
            StartLocalConsole();
            try
            {
                Process.Start(new ProcessStartInfo { FileName = "http://127.0.0.1:3000", UseShellExecute = true });
            }
            catch (Exception ex) { AddLog("Could not open browser: " + ex.Message, true); }
        }

        private void BridgeOnLogReceived(object sender, BridgeLogEventArgs args)
        {
            AddLog(args.Message, args.IsError);
        }

        private void BridgeOnTagRead(object sender, TagReadEventArgs args)
        {
            _pendingAntennaIncrements.AddOrUpdate(args.Read.Antenna, 1, (key, existing) => existing + 1);
        }

        private void AddLog(string message, bool isError)
        {
            _pendingLogLines.Enqueue("[" + DateTime.Now.ToString("HH:mm:ssfffff") + "] " + (isError ? "ERROR  " : "") + message);
        }

        private void FlushPendingUiUpdates()
        {
            if (IsDisposed || Disposing) return;

            var antennasUpdated = false;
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
                    antennasUpdated = true;
                }
            }

            if (!_pendingLogLines.IsEmpty)
            {
                _logs.BeginUpdate();
                try
                {
                    var added = 0;
                    string line;
                    while (added < 150 && _pendingLogLines.TryDequeue(out line))
                    {
                        _logs.Items.Add(line);
                        added += 1;
                    }
                    while (_logs.Items.Count > 400) _logs.Items.RemoveAt(0);
                    if (_logs.Items.Count > 0)
                        _logs.TopIndex = _logs.Items.Count - 1;
                }
                finally
                {
                    _logs.EndUpdate();
                }
            }

            if (antennasUpdated)
            {
                // Intentionally coalesced at 100 ms intervals so mass-start bursts keep WinForms responsive.
            }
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
            _uiRefreshTimer.Stop();
            _uiRefreshTimer.Dispose();
            _bridge.Dispose();
            if (_localConsoleProcess != null && !_localConsoleProcess.HasExited)
            {
                try
                {
                    try { _localConsoleProcess.StandardInput?.Close(); } catch (Exception ex) { AddLog("Local console stdin close warning: " + ex.Message, true); }
                    if (!_localConsoleProcess.WaitForExit(1500))
                        _localConsoleProcess.Kill();
                }
                catch (Exception ex)
                {
                    AddLog("Local console shutdown warning: " + ex.Message, true);
                }
            }
            base.OnFormClosing(e);
        }
    }
}
