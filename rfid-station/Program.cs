using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace RacePulseTimingStation
{
    internal static class Program
    {
        private static readonly object CrashLogLock = new object();

        [STAThread]
        private static void Main()
        {
            try { System.Diagnostics.Process.GetCurrentProcess().PriorityClass = System.Diagnostics.ProcessPriorityClass.AboveNormal; } catch { }
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += OnThreadException;
            AppDomain.CurrentDomain.UnhandledException += OnDomainUnhandledException;
            TaskScheduler.UnobservedTaskException += OnUnobservedTaskException;

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }

        private static void OnThreadException(object sender, ThreadExceptionEventArgs e)
        {
            WriteCrashLog("UIThreadException", e.Exception);
        }

        private static void OnDomainUnhandledException(object sender, UnhandledExceptionEventArgs e)
        {
            WriteCrashLog(
                e.IsTerminating ? "AppDomainUnhandledException(Terminating)" : "AppDomainUnhandledException",
                e.ExceptionObject as Exception ?? new Exception(Convert.ToString(e.ExceptionObject)));
        }

        private static void OnUnobservedTaskException(object sender, UnobservedTaskExceptionEventArgs e)
        {
            WriteCrashLog("UnobservedTaskException", e.Exception);
            e.SetObserved();
        }

        private static void WriteCrashLog(string source, Exception ex)
        {
            if (ex == null) return;
            try
            {
                var dir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "RacePulseTimingStation");
                Directory.CreateDirectory(dir);
                var logPath = Path.Combine(dir, "crash.log");
                if (File.Exists(logPath) && new FileInfo(logPath).Length > 1024 * 1024)
                {
                    var backupPath = Path.Combine(dir, "crash.log.1");
                    try { File.Copy(logPath, backupPath, true); } catch { }
                    File.WriteAllText(logPath, string.Empty, Encoding.UTF8);
                }
                var entry = "[" + DateTime.UtcNow.ToString("O") + "] [" + source + "] " + ex.GetType().FullName + ": " + ex.Message + Environment.NewLine + ex.StackTrace + Environment.NewLine + Environment.NewLine;
                lock (CrashLogLock)
                {
                    File.AppendAllText(logPath, entry, Encoding.UTF8);
                }
            }
            catch
            {
                // Never allow crash logger failure to trigger a secondary crash.
            }
        }
    }
}
