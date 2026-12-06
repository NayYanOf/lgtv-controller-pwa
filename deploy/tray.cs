// Icone na bandeja do Windows (compilado por instalar.ps1 em LGTV-Tray.exe; C# 5, compativel com o csc do Windows PowerShell).
// Menu: estado do servidor, abrir painel de PINs, ligar/parar o servidor, fechar o icone. Duplo clique abre o painel.
// Argumentos: --open (atalho do menu Iniciar: liga o servidor, abre o painel e garante o icone) | --start | --stop
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

static class Tray
{
    const string Task = "LGTV Controller";
    const string PanelUrl = "http://127.0.0.1:8790";
    static NotifyIcon ni;
    static ToolStripMenuItem status, toggle;
    static bool? lastUp;
    static string logFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "lgtv-controller", "tray.log");

    static void Log(string m)
    {
        try { Directory.CreateDirectory(Path.GetDirectoryName(logFile)); File.AppendAllText(logFile, DateTime.Now.ToString("s") + " " + m + "\r\n"); } catch { }
    }

    static bool IsUp()
    {
        try
        {
            using (TcpClient c = new TcpClient())
            {
                IAsyncResult r = c.BeginConnect("127.0.0.1", 8787, null, null);
                return r.AsyncWaitHandle.WaitOne(400) && c.Connected;
            }
        }
        catch { return false; }
    }

    static void Run(string file, string args)
    {
        try
        {
            ProcessStartInfo p = new ProcessStartInfo(file, args);
            p.CreateNoWindow = true; p.UseShellExecute = false;
            Process.Start(p);
        }
        catch (Exception e) { Log("Run " + file + ": " + e.Message); }
    }

    static void StartServer() { if (!IsUp()) Run("schtasks.exe", "/run /tn \"" + Task + "\""); }

    static void StopServer()
    {
        // 1) pede ao proprio servidor (saida limpa); 2) se continuar de pe, encerra a tarefa
        try
        {
            WebClient w = new WebClient();
            w.Proxy = null; // sem deteccao automatica de proxy (atrasava a chamada)
            string html = w.DownloadString(PanelUrl + "/");
            Match m = Regex.Match(html, "TOKEN = '([0-9a-f]+)'");
            if (m.Success)
            {
                w.Headers["x-admin-token"] = m.Groups[1].Value;
                w.Headers["Content-Type"] = "application/json";
                w.UploadString(PanelUrl + "/api/stop", "{}");
            }
        }
        catch (Exception e) { Log("StopServer api: " + e.Message); }
        for (int i = 0; i < 10 && IsUp(); i++) Thread.Sleep(400);
        if (IsUp()) Run("schtasks.exe", "/end /tn \"" + Task + "\"");
    }

    static void OpenPanelNow()
    {
        try
        {
            if (!IsUp())
            {
                StartServer();
                for (int i = 0; i < 24 && !IsUp(); i++) Thread.Sleep(500);
            }
            Process.Start(new ProcessStartInfo(PanelUrl) { UseShellExecute = true });
        }
        catch (Exception e) { Log("OpenPanel: " + e.Message); }
    }

    static void OpenPanel() { ThreadPool.QueueUserWorkItem(delegate { OpenPanelNow(); }); }

    static void Refresh()
    {
        ThreadPool.QueueUserWorkItem(delegate
        {
            bool up = IsUp();
            try
            {
                if (lastUp.HasValue && lastUp.Value == up) return;
                lastUp = up;
                ni.ContextMenuStrip.BeginInvoke((MethodInvoker)delegate
                {
                    status.Text = up ? "Servidor rodando" : "Servidor parado";
                    toggle.Text = up ? "Parar servidor" : "Ligar servidor";
                    ni.Text = up ? "Controle LG - rodando" : "Controle LG - parado";
                });
            }
            catch { }
        });
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length > 0)
        {
            if (args[0] == "--status") { Console.WriteLine(IsUp() ? "up" : "down"); return 0; }
            if (args[0] == "--start") { StartServer(); return 0; }
            if (args[0] == "--stop") { StopServer(); return 0; }
        }
        bool openNow = args.Length > 0 && args[0] == "--open";
        bool created;
        Mutex mutex = new Mutex(true, "Local\\LGTVControllerTrayExe", out created);
        if (!created) { if (openNow) OpenPanelNow(); return 0; } // icone ja esta na bandeja: so abre o painel
        try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.Normal; } catch { }
        if (openNow) OpenPanel();
        Application.EnableVisualStyles();
        Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { Log("UI: " + e.Exception); };

        ContextMenuStrip menu = new ContextMenuStrip();
        status = new ToolStripMenuItem("Controle LG"); status.Enabled = false;
        ToolStripMenuItem open = new ToolStripMenuItem("Abrir painel de PINs");
        open.Click += delegate { OpenPanel(); };
        toggle = new ToolStripMenuItem("Parar servidor");
        toggle.Click += delegate { ThreadPool.QueueUserWorkItem(delegate { if (IsUp()) StopServer(); else StartServer(); Refresh(); }); };
        ToolStripMenuItem quit = new ToolStripMenuItem("Fechar este ícone");
        quit.Click += delegate { ni.Visible = false; Application.Exit(); };
        menu.Items.Add(status); menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(open); menu.Items.Add(toggle);
        menu.Items.Add(new ToolStripSeparator()); menu.Items.Add(quit);

        string ico = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "icone.ico");
        ni = new NotifyIcon();
        ni.Icon = File.Exists(ico) ? new Icon(ico, 32, 32) : SystemIcons.Application;
        ni.Text = "Controle LG";
        ni.ContextMenuStrip = menu;
        ni.DoubleClick += delegate { OpenPanel(); };
        ni.Visible = true;

        System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
        t.Interval = 3000;
        t.Tick += delegate { Refresh(); };
        t.Start();
        // status inicial depois que o menu existe
        menu.CreateControl();
        Refresh();
        Application.Run();
        ni.Dispose();
        GC.KeepAlive(mutex);
        return 0;
    }
}
