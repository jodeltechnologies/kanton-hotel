// Development host only: isolated staging or a prepared synthetic fixture.
// Never opens the hosted site or launches a system browser.
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 1 && (args[0] == "--protect-token" || args[0] == "--reveal-token"))
            return CredentialVault.Run(args[0]);
        ApplicationConfiguration.Initialize();
        using var mutex = new Mutex(true, "Local\\KantonReceptionDesktop", out bool first);
        if (!first) { MessageBox.Show("KANTON Reception is already open."); return 0; }
        Application.Run(new ReceptionWindow());
        return 0;
    }
}

internal sealed class ReceptionWindow : Form
{
    private readonly WebView2 view = new() { Dock = DockStyle.Fill };
    private readonly Label loading = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Text = "Opening KANTON Reception…" };
    private Process? server;
    private bool closing;
    private string? startupLog;
    private readonly object logLock = new();
    private volatile bool captureStartup = true;
    private int logLines;

    private void Log(string message)
    {
        if (startupLog is null) return;
        try { lock (logLock) { if (logLines++ < 200) File.AppendAllText(startupLog, DateTimeOffset.Now.ToString("u") + " " + message[..Math.Min(message.Length, 1000)] + Environment.NewLine); } }
        catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    public ReceptionWindow()
    {
        Text = "KANTON Hotel V.I.P. | Reception";
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Width = 1280; Height = 820; MinimumSize = new Size(850, 600);
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(view); Controls.Add(loading); loading.BringToFront();
        Shown += async (_, _) => await StartReception();
        FormClosed += (_, _) => { closing = true; StopServer(); };
    }
    private void StopServer()
    {
        try { if(server is { HasExited:false }) server.Kill(entireProcessTree:true); }
        catch (InvalidOperationException) { }
        finally { server?.Dispose(); server = null; }
    }
    private async Task StartReception()
    {
        try
        {
            var root = AppContext.BaseDirectory;
            var logFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KantonReception", "Diagnostics");
            Directory.CreateDirectory(logFolder);
            startupLog = Path.Combine(logFolder, "startup.log");
            File.WriteAllText(startupLog, "KANTON local startup " + DateTimeOffset.Now.ToString("u") + Environment.NewLine);
            Log("Windows " + Environment.OSVersion.Version + "; architecture " + System.Runtime.InteropServices.RuntimeInformation.OSArchitecture);
            Log("Application path: " + root);
            var node = Path.Combine(root, "runtime", "node.exe");
            var app = Path.Combine(root, "app", "server.js");
            var db = Environment.GetEnvironmentVariable("KANTON_DESKTOP_DB");
            bool fixture = Environment.GetEnvironmentVariable("KANTON_DESKTOP_FIXTURE") == "1";
            bool stage = !fixture;
            // Double-click opens isolated staging without an activation or setup file.
            if (fixture && Environment.GetEnvironmentVariable("KANTON_DESKTOP_STAGING") == "1")
                throw new InvalidOperationException("Choose exactly one development environment.");
            if (stage) {
                var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KantonReception", "Staging");
                Directory.CreateDirectory(folder);
                db = Path.Combine(folder, "hotel.sqlite");
                Text += " (STAGING TEST)";
            }
            if (db is null || !Path.IsPathFullyQualified(db) || (fixture && !File.Exists(db)))
                throw new InvalidOperationException("A prepared local test database is required.");
            if (!File.Exists(node) || !File.Exists(app)) throw new FileNotFoundException("The bundled local hotel server is missing.");
            var listener = new TcpListener(IPAddress.Loopback, 0); listener.Start();
            var port = ((IPEndPoint)listener.LocalEndpoint).Port; listener.Stop();
            var origin = new Uri($"http://127.0.0.1:{port}/");
            var start = new ProcessStartInfo(node) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true, WorkingDirectory = Path.GetDirectoryName(app)! };
            start.ArgumentList.Add(app);
            start.Environment["HOSTNAME"] = "127.0.0.1";
            start.Environment["PORT"] = port.ToString();
            start.Environment["NEXT_PUBLIC_KANTON_DESKTOP"] = "1";
            start.Environment["KANTON_DESKTOP_RUNTIME"] = "1";
            start.Environment["KANTON_DESKTOP_DB"] = db;
            start.Environment["KANTON_DESKTOP_STAGING"] = stage ? "1" : "0";
            start.Environment["KANTON_DESKTOP_FIXTURE"] = fixture ? "1" : "0";
            start.Environment["KANTON_TOKEN_HELPER"] = Application.ExecutablePath;
            start.Environment.Remove("SUPABASE_SERVICE_ROLE_KEY");
            start.Environment.Remove("RESEND_API_KEY");
            start.Environment.Remove("NODE_OPTIONS");
            start.Environment.Remove("NODE_PATH");
            server = new Process { StartInfo = start };
            server.OutputDataReceived += (_, e) => { if (captureStartup && e.Data is not null) Log("engine: " + e.Data); };
            server.ErrorDataReceived += (_, e) => { if (captureStartup && e.Data is not null) Log("engine error: " + e.Data); };
            if (!server.Start()) throw new InvalidOperationException("Local engine could not start.");
            server.BeginOutputReadLine(); server.BeginErrorReadLine();
            using var client = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(2) };
            bool ready = false;
            for (int i=0; i<40 && !closing; i++) {
                if (server.HasExited) {
                    server.WaitForExit();
                    throw new InvalidOperationException($"Local engine stopped while starting (exit {server.ExitCode}, 0x{unchecked((uint)server.ExitCode):X8}).");
                }
                try { using var response = await client.GetAsync(new Uri(origin, "login")); if(response.IsSuccessStatusCode){ready=true;break;} }
                catch(HttpRequestException){} catch(TaskCanceledException){}
                await Task.Delay(500);
            }
            if (closing) return;
            if (!ready) throw new TimeoutException("The local engine did not respond.");
            Log("Local engine reached login.");
            captureStartup = false;
            var data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KantonReception", stage ? "StagingWebView" : "FixtureWebView");
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder:data);
            await view.EnsureCoreWebView2Async(environment);
            var core = view.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            bool IsLocal(string uri) => Uri.TryCreate(uri, UriKind.Absolute, out var target) && target.Scheme == origin.Scheme && target.Host == origin.Host && target.Port == origin.Port;
            core.NavigationStarting += (_,e) => { if (!IsLocal(e.Uri)) e.Cancel = true; };
            core.NewWindowRequested += (_,e) => { e.Handled = true; if (IsLocal(e.Uri)) core.Navigate(e.Uri); };
            // The CI fixture can verify that the actual bundled WebView is ready;
            // this diagnostic is never enabled for a staging or hotel launch.
            var readyFile = fixture ? Environment.GetEnvironmentVariable("KANTON_FIXTURE_READY_FILE") : null;
            if (!string.IsNullOrEmpty(readyFile) && Path.IsPathFullyQualified(readyFile))
                core.NavigationCompleted += (_,e) => {
                    if(e.IsSuccess && IsLocal(core.Source) && new Uri(core.Source).AbsolutePath == "/login")
                        File.WriteAllText(readyFile, "KANTON embedded login ready");
                };
            core.NavigationCompleted += (_, e) => { if (e.IsSuccess && IsLocal(core.Source) && new Uri(core.Source).AbsolutePath == "/login") Log("Embedded login ready."); };
            core.Navigate(new Uri(origin,"login").ToString());
            loading.Visible = false;
        }
        catch(Exception ex)
        {
            Log("Startup failed: " + ex.GetType().Name + ": " + ex.Message);
            StopServer();
            loading.Text = "Unable to open KANTON Reception.\n" + ex.Message + "\n\nStartup log: " + startupLog + "\n\nClick to copy the log location.";
            loading.Cursor = Cursors.Hand;
            loading.Click += (_, _) => { if (startupLog is not null) Clipboard.SetText(startupLog); };
        }
    }
}
