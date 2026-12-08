using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using RacePulseRfidBridge;

namespace RacePulseTimingStation
{
    internal sealed class SetupPresetsForm : Form
    {
        private sealed class AdapterChoice
        {
            public string Name { get; set; }
            public string Display { get; set; }
            public override string ToString() { return Display; }
        }

        private static readonly HttpClient DiagnosticHttp = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromMilliseconds(2000) };
        private readonly RfidBridgeService _bridge;
        private readonly Action<BridgeConfig> _applyConfig;
        private BridgeConfig _workingConfig;

        private readonly TextBox _lanHostInput = new TextBox();
        private readonly ComboBox _adapterCombo = new ComboBox();
        private readonly CheckBox _includeKeyOnExport = new CheckBox();
        private readonly RichTextBox _diagnosticsBox = new RichTextBox();
        private readonly Button _runDiagButton = new Button();

        public SetupPresetsForm(BridgeConfig currentConfig, RfidBridgeService bridge, Action<BridgeConfig> applyConfig)
        {
            _workingConfig = CloneConfig(currentConfig);
            _bridge = bridge;
            _applyConfig = applyConfig;

            Text = "Laptop Setup & Presets";
            MinimumSize = new Size(760, 680);
            Size = new Size(820, 740);
            StartPosition = FormStartPosition.CenterParent;
            BackColor = Color.FromArgb(20, 20, 23);
            ForeColor = Color.White;
            Font = new Font("Segoe UI", 9.5F);

            BuildLayout();
            RefreshAdapters();
            Shown += async (sender, args) => await RunDiagnosticsAsync();
        }

        private void BuildLayout()
        {
            var root = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(16),
                ColumnCount = 1,
                RowCount = 5
            };
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            Controls.Add(root);

            root.Controls.Add(BuildPresetsGroup(), 0, 0);
            root.Controls.Add(BuildNetworkGroup(), 0, 1);
            root.Controls.Add(BuildProfileSpoolGroup(), 0, 2);
            root.Controls.Add(BuildDiagnosticsGroup(), 0, 3);

            var footer = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.RightToLeft,
                AutoSize = true,
                Padding = new Padding(0, 8, 0, 0)
            };
            var closeButton = CreateActionButton("Close", Color.FromArgb(72, 72, 82));
            closeButton.Click += (sender, args) => Close();
            footer.Controls.Add(closeButton);
            root.Controls.Add(footer, 0, 4);
        }

        private Control BuildPresetsGroup()
        {
            var box = CreateSectionPanel("QUICK STATION PRESETS");
            var flow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true };

            var finishBtn = CreateActionButton("Finish Line (ANT1-2, 4000ms)", Color.FromArgb(62, 88, 154));
            finishBtn.Click += (s, e) => ApplyPreset("finish-standard", new[] { 1, 2 }, 4000, true, null, "Applied Finish Line preset (ANT1-ANT2, 4000 ms).");

            var startBtn = CreateActionButton("Mass Start + Mat (ANT1-4, 750ms)", Color.FromArgb(62, 88, 154));
            startBtn.Click += (s, e) => ApplyPreset("start-burst", new[] { 1, 2, 3, 4 }, 750, true, null, "Applied Mass Start + Mat preset (ANT1-ANT4, 750 ms).");

            var checkinBtn = CreateActionButton("Check-in Desk (ANT1, 2000ms)", Color.FromArgb(40, 114, 152));
            checkinBtn.Click += (s, e) => ApplyPreset("checkin-desk", new[] { 1 }, 2000, true, null, "Applied Check-in Desk preset (ANT1, 2000 ms).");

            var fullBtn = CreateActionButton("Full 8-Port (ANT1-8, 1500ms)", Color.FromArgb(40, 114, 152));
            fullBtn.Click += (s, e) => ApplyPreset("full-8port", new[] { 1, 2, 3, 4, 5, 6, 7, 8 }, 1500, true, null, "Applied Full 8-Port preset (ANT1-ANT8, 1500 ms).");

            var defaultsBtn = CreateActionButton("Reset Laptop Defaults", Color.FromArgb(80, 80, 90));
            defaultsBtn.Click += (s, e) => ApplyPreset("finish-standard", new[] { 1, 2 }, 4000, true, "http://127.0.0.1:3000/api/rfid-events", "Reset station to primary laptop defaults (192.168.0.128:1969 -> 127.0.0.1:3000).", true);

            flow.Controls.Add(finishBtn);
            flow.Controls.Add(startBtn);
            flow.Controls.Add(checkinBtn);
            flow.Controls.Add(fullBtn);
            flow.Controls.Add(defaultsBtn);

            var lanRow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 8, 0, 0) };
            lanRow.Controls.Add(new Label { Text = "Secondary LAN Laptop Host IP:", AutoSize = true, Padding = new Padding(0, 7, 6, 0), ForeColor = Color.FromArgb(205, 205, 212) });
            _lanHostInput.Width = 170;
            _lanHostInput.BackColor = Color.FromArgb(18, 18, 21);
            _lanHostInput.ForeColor = Color.White;
            _lanHostInput.Text = "192.168.1.100";
            _lanHostInput.Margin = new Padding(0, 3, 8, 0);
            var lanBtn = CreateActionButton("Use Secondary LAN Host", Color.FromArgb(130, 88, 28));
            lanBtn.Click += (s, e) =>
            {
                var host = _lanHostInput.Text.Trim();
                if (!IsValidLanHost(host))
                {
                    MessageBox.Show(this, "Enter a valid LAN IPv4 address or hostname (for example 192.168.1.100).", "Invalid Host", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                ApplyPreset("lan-client", _workingConfig.Antennas, _workingConfig.DedupeMilliseconds, _workingConfig.DedupeAcrossAntennas, "http://" + host + ":3000/api/rfid-events", "Configured Secondary LAN Laptop endpoint: http://" + host + ":3000/api/rfid-events");
            };
            lanRow.Controls.Add(_lanHostInput);
            lanRow.Controls.Add(lanBtn);

            var stack = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, RowCount = 2 };
            stack.Controls.Add(flow, 0, 0);
            stack.Controls.Add(lanRow, 0, 1);
            box.Controls.Add(stack);
            return box;
        }

        private Control BuildNetworkGroup()
        {
            var box = CreateSectionPanel("WINDOWS ETHERNET & FIREWALL SETUP (ANY LAPTOP)");
            var stack = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, RowCount = 2 };

            var adapterRow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true };
            adapterRow.Controls.Add(new Label { Text = "Network adapter:", AutoSize = true, Padding = new Padding(0, 6, 6, 0), ForeColor = Color.FromArgb(205, 205, 212) });
            _adapterCombo.DropDownStyle = ComboBoxStyle.DropDownList;
            _adapterCombo.Width = 420;
            _adapterCombo.BackColor = Color.FromArgb(18, 18, 21);
            _adapterCombo.ForeColor = Color.White;
            var refreshBtn = CreateActionButton("Refresh", Color.FromArgb(60, 60, 68));
            refreshBtn.Height = 30;
            refreshBtn.Click += (s, e) => RefreshAdapters();
            adapterRow.Controls.Add(_adapterCombo);
            adapterRow.Controls.Add(refreshBtn);

            var actionRow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 8, 0, 0) };
            var staticIpBtn = CreateActionButton("Set Ethernet IP (192.168.0.10)", Color.FromArgb(62, 88, 154));
            staticIpBtn.Click += async (s, e) => await ConfigureSelectedAdapterStaticAsync();

            var dhcpBtn = CreateActionButton("Restore DHCP", Color.FromArgb(80, 80, 90));
            dhcpBtn.Click += async (s, e) => await ConfigureSelectedAdapterDhcpAsync();

            var fwBtn = CreateActionButton("Allow Port 3000 in Firewall", Color.FromArgb(40, 114, 152));
            fwBtn.Click += async (s, e) => await AllowPort3000FirewallAsync();

            actionRow.Controls.Add(staticIpBtn);
            actionRow.Controls.Add(dhcpBtn);
            actionRow.Controls.Add(fwBtn);

            stack.Controls.Add(adapterRow, 0, 0);
            stack.Controls.Add(actionRow, 0, 1);
            box.Controls.Add(stack);
            return box;
        }

        private Control BuildProfileSpoolGroup()
        {
            var box = CreateSectionPanel("PROFILE SHARING & SPOOL MAINTENANCE");
            var row = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true };

            var exportBtn = CreateActionButton("Export Profile (.json)", Color.FromArgb(62, 88, 154));
            exportBtn.Click += (s, e) => ExportProfile();

            var importBtn = CreateActionButton("Import Profile (.json)", Color.FromArgb(40, 114, 152));
            importBtn.Click += (s, e) => ImportProfile();

            _includeKeyOnExport.Text = "Include Bridge Key (only for pairing LAN laptops)";
            _includeKeyOnExport.AutoSize = true;
            _includeKeyOnExport.ForeColor = Color.FromArgb(205, 205, 212);
            _includeKeyOnExport.Padding = new Padding(6, 7, 10, 0);

            var clearSpoolBtn = CreateActionButton("Reset Queue (Queued & Failed)", Color.FromArgb(164, 58, 48));
            clearSpoolBtn.Click += async (s, e) => await ClearQueuedScansAsync();

            var exportSpoolBtn = CreateActionButton("Export Spool Copy (.ndjson)", Color.FromArgb(24, 120, 82));
            exportSpoolBtn.Click += async (s, e) => await ExportSpoolBackupAsync();

            var openSpoolDirBtn = CreateActionButton("Open Spool Folder", Color.FromArgb(72, 72, 82));
            openSpoolDirBtn.Click += (s, e) => OpenSpoolFolder();

            row.Controls.Add(exportBtn);
            row.Controls.Add(importBtn);
            row.Controls.Add(_includeKeyOnExport);
            row.Controls.Add(exportSpoolBtn);
            row.Controls.Add(openSpoolDirBtn);
            row.Controls.Add(clearSpoolBtn);
            box.Controls.Add(row);
            return box;
        }

        private Control BuildDiagnosticsGroup()
        {
            var box = CreateSectionPanel("LAPTOP READINESS DIAGNOSTICS (COPYABLE)");
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 2 };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

            var toolbar = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 0, 0, 8) };
            _runDiagButton.Click += async (s, e) => await RunDiagnosticsAsync();
            ConfigureButtonAppearance(_runDiagButton, "Run Diagnostics", Color.FromArgb(212, 62, 50));

            var copyBtn = CreateActionButton("Copy Diagnostics", Color.FromArgb(60, 60, 68));
            copyBtn.Click += (s, e) => CopyDiagnosticsText();

            toolbar.Controls.Add(_runDiagButton);
            toolbar.Controls.Add(copyBtn);

            _diagnosticsBox.Dock = DockStyle.Fill;
            _diagnosticsBox.ReadOnly = true;
            _diagnosticsBox.BackColor = Color.FromArgb(12, 12, 14);
            _diagnosticsBox.ForeColor = Color.FromArgb(228, 228, 234);
            _diagnosticsBox.Font = new Font("Consolas", 9.5F);
            _diagnosticsBox.BorderStyle = BorderStyle.FixedSingle;
            _diagnosticsBox.WordWrap = true;

            var ctx = new ContextMenuStrip();
            ctx.Items.Add("Copy Selected", null, (s, e) => { if (!string.IsNullOrEmpty(_diagnosticsBox.SelectedText)) SafeSetClipboardText(_diagnosticsBox.SelectedText); });
            ctx.Items.Add("Copy All", null, (s, e) => CopyDiagnosticsText());
            _diagnosticsBox.ContextMenuStrip = ctx;

            layout.Controls.Add(toolbar, 0, 0);
            layout.Controls.Add(_diagnosticsBox, 0, 1);
            box.Controls.Add(layout);
            return box;
        }

        private static Panel CreateSectionPanel(string title)
        {
            var panel = new Panel
            {
                Dock = DockStyle.Fill,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                BackColor = Color.FromArgb(29, 29, 33),
                BorderStyle = BorderStyle.FixedSingle,
                Padding = new Padding(12, 32, 12, 12),
                Margin = new Padding(0, 0, 0, 10)
            };
            var heading = new Label
            {
                Text = title,
                AutoSize = true,
                Location = new Point(12, 8),
                Font = new Font("Segoe UI", 9.5F, FontStyle.Bold),
                ForeColor = Color.FromArgb(255, 91, 75)
            };
            panel.Controls.Add(heading);
            return panel;
        }

        private static Button CreateActionButton(string text, Color color)
        {
            var button = new Button();
            ConfigureButtonAppearance(button, text, color);
            return button;
        }

        private static void ConfigureButtonAppearance(Button button, string text, Color color)
        {
            button.Text = text;
            button.AutoSize = true;
            button.Height = 32;
            button.Padding = new Padding(10, 2, 10, 2);
            button.Margin = new Padding(0, 2, 8, 2);
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderSize = 0;
            button.BackColor = color;
            button.ForeColor = Color.White;
            button.Font = new Font("Segoe UI", 9F, FontStyle.Bold);
        }

        private void ApplyPreset(string profileKey, int[] antennas, int dedupeMs, bool dedupeAcross, string endpointOverride, string summary, bool resetReaderAddress = false)
        {
            _workingConfig.StationProfile = profileKey;
            _workingConfig.Antennas = (antennas ?? new[] { 1, 2 }).ToArray();
            _workingConfig.DedupeMilliseconds = dedupeMs;
            _workingConfig.DedupeAcrossAntennas = dedupeAcross;
            if (!string.IsNullOrWhiteSpace(endpointOverride))
                _workingConfig.RacePulseEndpoint = endpointOverride;
            if (resetReaderAddress)
            {
                _workingConfig.ReaderIp = "192.168.0.128";
                _workingConfig.ReaderPort = 1969;
            }
            _applyConfig(CloneConfig(_workingConfig));
            AppendDiagLine("[PRESET] " + summary);
        }

        private void RefreshAdapters()
        {
            if (IsDisposed || Disposing) return;
            _adapterCombo.Items.Clear();
            try
            {
                var adapters = NetworkInterface.GetAllNetworkInterfaces()
                    .Where(nic => nic.NetworkInterfaceType != NetworkInterfaceType.Loopback && nic.NetworkInterfaceType != NetworkInterfaceType.Tunnel)
                    .OrderByDescending(nic => nic.NetworkInterfaceType == NetworkInterfaceType.Ethernet || nic.NetworkInterfaceType == NetworkInterfaceType.GigabitEthernet)
                    .ThenByDescending(nic => nic.OperationalStatus == OperationalStatus.Up)
                    .ToList();

                foreach (var nic in adapters)
                {
                    var ips = nic.GetIPProperties().UnicastAddresses
                        .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork)
                        .Select(a => a.Address.ToString())
                        .ToArray();
                    var ipLabel = ips.Length > 0 ? string.Join(", ", ips) : "no IPv4";
                    _adapterCombo.Items.Add(new AdapterChoice
                    {
                        Name = nic.Name,
                        Display = nic.Name + " [" + nic.OperationalStatus + "] (" + ipLabel + ")"
                    });
                }
                if (_adapterCombo.Items.Count > 0)
                    _adapterCombo.SelectedIndex = 0;
            }
            catch (Exception ex)
            {
                AppendDiagLine("[ERROR] Could not enumerate network adapters: " + ex.Message);
            }
        }

        private string ValidateSelectedAdapterName()
        {
            var choice = _adapterCombo.SelectedItem as AdapterChoice;
            if (choice == null || string.IsNullOrWhiteSpace(choice.Name))
                throw new InvalidOperationException("Select a network adapter first.");

            var name = choice.Name;
            if (name.IndexOfAny(new[] { '"', '\r', '\n', '&', '|', ';', '<', '>' }) >= 0)
                throw new InvalidOperationException("Selected adapter name contains unsupported characters.");

            var exists = NetworkInterface.GetAllNetworkInterfaces().Any(nic => string.Equals(nic.Name, name, StringComparison.Ordinal));
            if (!exists)
                throw new InvalidOperationException("Selected network adapter is no longer present. Click Refresh.");

            return name;
        }

        private async Task ConfigureSelectedAdapterStaticAsync()
        {
            if (IsDisposed || Disposing) return;
            try
            {
                var adapterName = ValidateSelectedAdapterName();
                var exitCode = await RunElevatedNetshAsync("interface ip set address name=\"" + adapterName + "\" static 192.168.0.10 255.255.255.0");
                if (IsDisposed || Disposing) return;
                if (exitCode == 0)
                {
                    AppendDiagLine("[NETWORK] Set '" + adapterName + "' IPv4 to 192.168.0.10 / 255.255.255.0.");
                    RefreshAdapters();
                    await RunDiagnosticsAsync();
                }
                else
                {
                    AppendDiagLine("[ERROR] netsh exited with code " + exitCode + " while setting static IP on '" + adapterName + "'.");
                }
            }
            catch (Exception ex)
            {
                AppendDiagLine("[ERROR] " + ex.Message);
            }
        }

        private async Task ConfigureSelectedAdapterDhcpAsync()
        {
            if (IsDisposed || Disposing) return;
            try
            {
                var adapterName = ValidateSelectedAdapterName();
                var exitCode = await RunElevatedNetshAsync("interface ip set address name=\"" + adapterName + "\" dhcp");
                if (IsDisposed || Disposing) return;
                if (exitCode == 0)
                {
                    AppendDiagLine("[NETWORK] Restored DHCP on '" + adapterName + "'.");
                    RefreshAdapters();
                    await RunDiagnosticsAsync();
                }
                else
                {
                    AppendDiagLine("[ERROR] netsh exited with code " + exitCode + " while restoring DHCP on '" + adapterName + "'.");
                }
            }
            catch (Exception ex)
            {
                AppendDiagLine("[ERROR] " + ex.Message);
            }
        }

        private async Task AllowPort3000FirewallAsync()
        {
            if (IsDisposed || Disposing) return;
            try
            {
                var exitCode = await RunElevatedNetshAsync("advfirewall firewall add rule name=\"RacePulse Local Hub (TCP 3000)\" dir=in action=allow protocol=TCP localport=3000");
                if (IsDisposed || Disposing) return;
                if (exitCode == 0)
                    AppendDiagLine("[FIREWALL] Added Windows Firewall inbound rule for TCP port 3000.");
                else
                    AppendDiagLine("[ERROR] Firewall command exited with code " + exitCode + ".");
            }
            catch (Exception ex)
            {
                AppendDiagLine("[ERROR] " + ex.Message);
            }
        }

        private static Task<int> RunElevatedNetshAsync(string arguments)
        {
            return Task.Run(() =>
            {
                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = "netsh",
                        Arguments = arguments,
                        UseShellExecute = true,
                        Verb = "runas",
                        WindowStyle = ProcessWindowStyle.Hidden
                    };
                    using (var proc = Process.Start(psi))
                    {
                        if (proc == null) return -1;
                        proc.WaitForExit();
                        return proc.ExitCode;
                    }
                }
                catch (Win32Exception ex)
                {
                    if (ex.NativeErrorCode == 1223)
                        throw new InvalidOperationException("Administrator approval (UAC) was cancelled.");
                    throw;
                }
            });
        }

        private void ExportProfile()
        {
            using (var dialog = new SaveFileDialog
            {
                Title = "Export Timing Station Profile",
                Filter = "JSON files (*.json)|*.json",
                FileName = "racepulse-station-profile.json"
            })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                var exportCopy = CloneConfig(_workingConfig);
                if (!_includeKeyOnExport.Checked)
                    exportCopy.BridgeKey = "";
                File.WriteAllText(dialog.FileName, new JavaScriptSerializer().Serialize(exportCopy), Encoding.UTF8);
                AppendDiagLine("[PROFILE] Exported profile to " + dialog.FileName + (_includeKeyOnExport.Checked ? " (with Bridge Key)." : " (Bridge Key omitted)."));
            }
        }

        private void ImportProfile()
        {
            using (var dialog = new OpenFileDialog
            {
                Title = "Import Timing Station Profile",
                Filter = "JSON files (*.json)|*.json"
            })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    var imported = new JavaScriptSerializer().Deserialize<BridgeConfig>(File.ReadAllText(dialog.FileName, Encoding.UTF8));
                    if (imported == null)
                        throw new InvalidOperationException("Selected JSON file did not contain a valid station profile.");
                    if (string.IsNullOrWhiteSpace(imported.BridgeKey))
                        imported.BridgeKey = _workingConfig.BridgeKey;
                    BridgeConfig.Validate(imported);
                    _workingConfig = CloneConfig(imported);
                    _applyConfig(CloneConfig(_workingConfig));
                    AppendDiagLine("[PROFILE] Imported and applied profile from " + dialog.FileName + ".");
                }
                catch (Exception ex)
                {
                    MessageBox.Show(this, "Could not import profile: " + ex.Message, "Import Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    AppendDiagLine("[ERROR] Profile import failed: " + ex.Message);
                }
            }
        }

        private async Task ExportSpoolBackupAsync()
        {
            if (IsDisposed || Disposing) return;
            using (var dialog = new SaveFileDialog
            {
                Title = "Export Read-Only Spool Backup Copy",
                Filter = "NDJSON spool files (*.ndjson)|*.ndjson|All files (*.*)|*.*",
                FileName = "racepulse-spool-backup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".ndjson"
            })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    var exported = await Task.Run(() => _bridge.ExportSpoolBackupCopy(_workingConfig.SpoolDirectory, dialog.FileName, true));
                    if (IsDisposed || Disposing) return;
                    AppendDiagLine("[SPOOL] Exported " + exported + " scan(s) to " + dialog.FileName + " (original spool untouched).");
                }
                catch (Exception ex)
                {
                    if (!IsDisposed && !Disposing)
                        AppendDiagLine("[ERROR] Failed to export spool copy: " + ex.Message);
                }
            }
        }

        private void OpenSpoolFolder()
        {
            try
            {
                var dir = _bridge.GetSpoolDirectoryPath(_workingConfig.SpoolDirectory);
                Directory.CreateDirectory(dir);
                Process.Start(new ProcessStartInfo { FileName = dir, UseShellExecute = true });
                AppendDiagLine("[SPOOL] Opened spool folder: " + dir);
            }
            catch (Exception ex)
            {
                AppendDiagLine("[ERROR] Could not open spool folder: " + ex.Message);
            }
        }

        private async Task ClearQueuedScansAsync()
        {
            if (IsDisposed || Disposing) return;
            try
            {
                var counts = await Task.Run(() => _bridge.GetQueueCounts(_workingConfig.SpoolDirectory));
                if (IsDisposed || Disposing) return;
                if (counts.TotalCount == 0)
                {
                    AppendDiagLine("[SPOOL] Queue is already empty (0 queued, 0 failed).");
                    return;
                }

                var confirm = MessageBox.Show(
                    this,
                    "Discard " + counts.PendingCount + " queued and " + counts.DeadLetterCount + " failed scan(s) from the local bridge spool? Use this only to discard old scans before race day.",
                    "Confirm Reset Queue",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2);
                if (confirm != DialogResult.Yes) return;

                var result = await Task.Run(() => _bridge.ResetQueues(_workingConfig.SpoolDirectory, true));
                if (IsDisposed || Disposing) return;
                AppendDiagLine("[SPOOL] Queue reset: cleared " + result.ClearedPendingCount + " queued and " + result.ClearedDeadLetterCount + " failed scan(s).");
                await RunDiagnosticsAsync();
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    AppendDiagLine("[ERROR] Failed to reset queue: " + ex.Message);
            }
        }

        private async Task RunDiagnosticsAsync()
        {
            if (IsDisposed || Disposing) return;
            _runDiagButton.Enabled = false;
            try
            {
                var sb = new StringBuilder();
                sb.AppendLine("=== RacePulse Timing Station Laptop Diagnostics ===");
                sb.AppendLine("Time (Local): " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss zzz"));
                sb.AppendLine("Time (UTC):   " + DateTime.UtcNow.ToString("yyyy-MM-dd HH:mm:ss 'UTC'"));

                LocalConsolePackage pkg;
                if (LocalConsoleLocator.TryResolve(AppDomain.CurrentDomain.BaseDirectory, out pkg))
                    sb.AppendLine("[OK] Local RacePulse package: " + pkg.SourceDescription);
                else
                    sb.AppendLine("[FAIL] Local RacePulse package: NOT FOUND");

                var subnetIps = new List<string>();
                foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (nic.OperationalStatus != OperationalStatus.Up) continue;
                    foreach (var ua in nic.GetIPProperties().UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily == AddressFamily.InterNetwork && ua.Address.ToString().StartsWith("192.168.0.", StringComparison.Ordinal))
                            subnetIps.Add(nic.Name + " (" + ua.Address + ")");
                    }
                }
                if (subnetIps.Count > 0)
                    sb.AppendLine("[OK] Reader subnet (192.168.0.x): " + string.Join(", ", subnetIps));
                else
                    sb.AppendLine("[WARN] No active 192.168.0.x adapter found. Use 'Set Ethernet IP (192.168.0.10)' above if wired directly to VF-787P.");

                var healthSummary = await CheckServerHealthSummaryAsync();
                if (IsDisposed || Disposing) return;
                sb.AppendLine(healthSummary);

                var readerResult = await Task.Run(() => _bridge.TestConnection(_workingConfig));
                if (IsDisposed || Disposing) return;
                sb.AppendLine((readerResult.Success ? "[OK] Reader: " : "[FAIL] Reader: ") + readerResult.Message);

                var queueCounts = await Task.Run(() => _bridge.GetQueueCounts(_workingConfig.SpoolDirectory));
                if (IsDisposed || Disposing) return;
                sb.AppendLine("[INFO] Spool queue: " + queueCounts.PendingCount + " queued | " + queueCounts.DeadLetterCount + " dead-letter");
                sb.AppendLine("[INFO] Spool path:  " + _bridge.GetSpoolDirectoryPath(_workingConfig.SpoolDirectory));

                _diagnosticsBox.Text = sb.ToString();
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    _diagnosticsBox.Text = "[ERROR] Diagnostics failed: " + ex.Message;
            }
            finally
            {
                if (!IsDisposed && !Disposing)
                    _runDiagButton.Enabled = true;
            }
        }

        private async Task<string> CheckServerHealthSummaryAsync()
        {
            try
            {
                var endpoint = string.IsNullOrWhiteSpace(_workingConfig.RacePulseEndpoint) ? "http://127.0.0.1:3000/api/rfid-events" : _workingConfig.RacePulseEndpoint.Trim();
                var uri = new Uri(endpoint, UriKind.Absolute);
                var healthUrl = uri.GetLeftPart(UriPartial.Authority) + "/api/health";
                using (var resp = await DiagnosticHttp.GetAsync(healthUrl))
                {
                    var body = await resp.Content.ReadAsStringAsync();
                    if (!resp.IsSuccessStatusCode)
                        return "[FAIL] Server health (" + healthUrl + "): HTTP " + (int)resp.StatusCode;
                    var map = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(body);
                    var keyLoaded = map != null && map.ContainsKey("bridgeKeyLoaded") && Convert.ToBoolean(map["bridgeKeyLoaded"]);
                    var configured = map != null && map.ContainsKey("bridgeConfigured") && Convert.ToBoolean(map["bridgeConfigured"]);
                    var raceId = map != null && map.ContainsKey("bridgeRaceId") && map["bridgeRaceId"] != null ? map["bridgeRaceId"].ToString() : "(unbound)";
                    return "[OK] Server (" + healthUrl + "): online | bridgeKeyLoaded=" + keyLoaded + " | bridgeConfigured=" + configured + " | raceId=" + raceId;
                }
            }
            catch (Exception ex)
            {
                return "[WARN] Server health unreachable: " + ex.Message;
            }
        }

        private void SafeSetClipboardText(string text)
        {
            if (string.IsNullOrWhiteSpace(text)) return;
            try
            {
                Clipboard.SetText(text);
            }
            catch (ExternalException ex)
            {
                AppendDiagLine("[WARN] Clipboard busy: " + ex.Message);
            }
        }

        private void CopyDiagnosticsText()
        {
            SafeSetClipboardText(_diagnosticsBox.Text);
        }

        private void AppendDiagLine(string line)
        {
            if (IsDisposed || Disposing) return;
            _diagnosticsBox.AppendText((_diagnosticsBox.TextLength > 0 ? Environment.NewLine : "") + line);
            _diagnosticsBox.SelectionStart = _diagnosticsBox.TextLength;
            _diagnosticsBox.ScrollToCaret();
        }

        private static bool IsValidLanHost(string host)
        {
            if (string.IsNullOrWhiteSpace(host)) return false;
            IPAddress ip;
            if (IPAddress.TryParse(host, out ip)) return ip.AddressFamily == AddressFamily.InterNetwork;
            return Uri.CheckHostName(host) == UriHostNameType.Dns;
        }

        private static BridgeConfig CloneConfig(BridgeConfig src)
        {
            if (src == null) return new BridgeConfig();
            return new BridgeConfig
            {
                ReaderIp = src.ReaderIp,
                ReaderPort = src.ReaderPort,
                Antennas = src.Antennas != null ? src.Antennas.ToArray() : new[] { 1, 2 },
                RacePulseEndpoint = src.RacePulseEndpoint,
                DedupeMilliseconds = src.DedupeMilliseconds,
                DedupeAcrossAntennas = src.DedupeAcrossAntennas,
                StationProfile = src.StationProfile,
                BridgeKey = src.BridgeKey,
                RaceId = src.RaceId,
                SpoolDirectory = src.SpoolDirectory
            };
        }
    }
}
