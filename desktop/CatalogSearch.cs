using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal sealed class CatalogSearch(string account, string tesseract)
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);

    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Bounds bounds);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flag);
    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int left, int top);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint left, uint top, uint data, UIntPtr extra);

    [StructLayout(LayoutKind.Sequential)]
    private struct LastInput { public uint Size, Tick; }

    internal static uint InputTick()
    {
        var info = new LastInput { Size = (uint)Marshal.SizeOf(typeof(LastInput)) };
        if (!GetLastInputInfo(ref info)) throw new InvalidOperationException("input-state-unknown");
        return info.Tick;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Bounds { public int Left, Top, Right, Bottom; }

    public static IntPtr FocusMain()
    {
        int session = Process.GetCurrentProcess().SessionId;
        var main = Process.GetProcessesByName("Weixin").Where(process =>
            process.SessionId == session && process.MainWindowHandle != IntPtr.Zero &&
            process.MainWindowTitle == "微信").ToArray();
        if (main.Length != 1) throw new InvalidOperationException("wechat-main-not-unique");
        IntPtr handle = main[0].MainWindowHandle;
        var name = new StringBuilder(160);
        GetClassName(handle, name, name.Capacity);
        if (!name.ToString().EndsWith("QWindowIcon")) throw new InvalidOperationException("unexpected-window");
        if (IsIconic(handle)) { ShowWindowAsync(handle, 9); Thread.Sleep(300); }
        if (GetForegroundWindow() != handle) { SetForegroundWindow(handle); Thread.Sleep(350); }
        if (GetForegroundWindow() != handle) throw new InvalidOperationException("activation-failed");
        return handle;
    }

    private static Rectangle WindowArea(IntPtr window)
    {
        Bounds bounds;
        if (window == IntPtr.Zero || GetForegroundWindow() != window || !GetWindowRect(window, out bounds))
            throw new InvalidOperationException("window-changed");
        return Rectangle.FromLTRB(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom);
    }

    private static Rectangle SearchPanel(IntPtr window, Rectangle expected, double scale)
    {
        var point = new Point(expected.Left + (int)(175 * scale), expected.Top + (int)(95 * scale));
        IntPtr popup = GetAncestor(WindowFromPoint(point), 2);
        int parentProcess, popupProcess;
        GetWindowThreadProcessId(window, out parentProcess);
        GetWindowThreadProcessId(popup, out popupProcess);
        if (popup == window || popupProcess != parentProcess) return Rectangle.Empty;
        Bounds rect;
        var name = new StringBuilder(160);
        GetClassName(popup, name, name.Capacity);
        if (!name.ToString().EndsWith("QWindowToolSaveBits") || !GetWindowRect(popup, out rect)) return Rectangle.Empty;
        var panel = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
        if (panel.Width < 250 * scale || panel.Width > 480 * scale || panel.Height < 64 * scale ||
            Math.Abs(panel.Left - expected.Left - 100 * scale) > 30 * scale ||
            Math.Abs(panel.Top - expected.Top - 60 * scale) > 24 * scale) return Rectangle.Empty;
        panel.Inflate(-(int)(17 * scale), -(int)(17 * scale));
        return Rectangle.Intersect(expected, panel);
    }

    private static void CheckArea(IntPtr window, Rectangle expected, Rectangle region)
    {
        if (WindowArea(window) != expected || !expected.Contains(region)) throw new InvalidOperationException("window-changed");
        IntPtr surface = window;
        var panel = SearchPanel(window, expected, GetDpiForWindow(window) / 96.0);
        if (!panel.IsEmpty && panel.Contains(region)) surface = GetAncestor(WindowFromPoint(new Point(panel.Left + panel.Width / 2, panel.Top + 25)), 2);
        for (int top = region.Top; top < region.Bottom; top += 20)
        for (int left = region.Left; left < region.Right; left += 20)
        {
            var hit = WindowFromPoint(new Point(left, top));
            if (GetAncestor(hit, 2) != surface) throw new InvalidOperationException("region-obscured");
        }
    }

    internal static string Read(Bitmap image, string mode, string tesseract)
    {
        if (!Path.IsPathFullyQualified(tesseract) || !File.Exists(tesseract) ||
            !string.Equals(Path.GetFileName(tesseract), "tesseract.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("ocr-unconfigured");
        var start = new ProcessStartInfo(tesseract,
            "stdin stdout -l chi_sim --psm " + mode + " -c tessedit_create_tsv=1") {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8, RedirectStandardError = true
        };
        using (var worker = Process.Start(start) ?? throw new InvalidOperationException("ocr-start-failed"))
        {
            var output = worker.StandardOutput.ReadToEndAsync();
            worker.BeginErrorReadLine();
            image.Save(worker.StandardInput.BaseStream, ImageFormat.Png);
            worker.StandardInput.Close();
            if (!worker.WaitForExit(8000)) { worker.Kill(); throw new InvalidOperationException("ocr-timeout"); }
            if (worker.ExitCode != 0) throw new InvalidOperationException("ocr-failed");
            return output.Result;
        }
    }

    private sealed class Marker
    {
        public required string Label;
        public bool Exact;
        public Rectangle Area;
    }

    private List<Marker> Markers(string tsv, Rectangle region, Rectangle? filter = null)
    {
        var results = new List<Marker>();
        string text = "";
        string? previous = null;
        Rectangle line = Rectangle.Empty;
        foreach (string row in (tsv + "\n").Split('\n'))
        {
            var fields = row.TrimEnd('\r').Split('\t');
            bool word = fields.Length == 12 && fields[0] == "5";
            string? key = word ? string.Join(":", fields, 1, 4) : null;
            if (key != previous && text.Length > 0)
            {
                foreach (string marker in new[] { "搜索", "公众号", "文章", account })
                {
                    if (!text.Contains(marker)) continue;
                    results.Add(new Marker { Label = marker, Exact = text == marker,
                        Area = new Rectangle(region.Left + line.Left / 2, region.Top + line.Top / 2, line.Width / 2, line.Height / 2) });
                }
                text = "";
            }
            previous = key;
            if (!word || string.IsNullOrWhiteSpace(fields[11])) continue;
            var box = new Rectangle(int.Parse(fields[6]), int.Parse(fields[7]), int.Parse(fields[8]), int.Parse(fields[9]));
            if (filter.HasValue && !filter.Value.Contains(region.Left + box.Left / 2, region.Top + box.Top / 2)) continue;
            line = text.Length == 0 ? box : Rectangle.Union(line, box);
            text += fields[11].Trim();
        }
        return results;
    }

    private List<Marker> Scan(IntPtr handle, Rectangle window, Rectangle region, string mode, Rectangle? filter = null)
    {
        CheckArea(handle, window, region);
        using (var image = new Bitmap(region.Width, region.Height))
        using (var enlarged = new Bitmap(region.Width * 2, region.Height * 2))
        {
            using (var graphics = Graphics.FromImage(image)) graphics.CopyFromScreen(region.Location, Point.Empty, region.Size);
            CheckArea(handle, window, region);
            using (var graphics = Graphics.FromImage(enlarged))
            {
                graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                graphics.DrawImage(image, 0, 0, enlarged.Width, enlarged.Height);
            }
            string tsv = Read(enlarged, mode, tesseract);
            var result = Markers(tsv, region, filter);
            CheckArea(handle, window, region);
            return result;
        }
    }

    internal static void ClickTab(Window window, Rectangle bounds)
    {
        window.EnsureClear(bounds);
        var point = new Point(bounds.Left + bounds.Width / 2, bounds.Top + bounds.Height / 2);
        var previous = Cursor.Position;
        if (!SetCursorPos(point.X, point.Y) || Cursor.Position != point ||
            GetAncestor(WindowFromPoint(point), 2) != new IntPtr(window.Root.Current.NativeWindowHandle))
            throw new InvalidOperationException("tab-obscured");
        try
        {
            window.EnsureActive();
            if (Cursor.Position != point) throw new InvalidOperationException("input-changed");
            mouse_event(6, 0, 0, 0, UIntPtr.Zero);
        }
        finally
        {
            if (Cursor.Position == point) SetCursorPos(previous.X, previous.Y);
        }
    }

    public void SelectAccount(IntPtr handle)
    {
        if (!Path.IsPathFullyQualified(tesseract) || !File.Exists(tesseract) ||
            !string.Equals(Path.GetFileName(tesseract), "tesseract.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("ocr-unconfigured");
        var window = WindowArea(handle);
        double scale = GetDpiForWindow(handle) / 96.0;
        if (scale < 1 || window.Width < 650 * scale || window.Height < 440 * scale)
            throw new InvalidOperationException("unexpected-window-size");
        var panel = SearchPanel(handle, window, scale);
        if (panel.IsEmpty)
        {
            uint before = InputTick();
            var header = new Rectangle(window.Left + (int)(65 * scale), window.Top + (int)(15 * scale),
                (int)(285 * scale), (int)(57 * scale));
            bool Recognized(string mode) => Scan(handle, window, header, mode).Any(marker =>
                (marker.Label == "搜索" || marker.Label == account) && marker.Area.Top < window.Top + 70 * scale);
            if (!Recognized("11") && !Recognized("6"))
                throw new InvalidOperationException("search-not-found");
            if (InputTick() != before) throw new InvalidOperationException("input-changed");
            CheckArea(handle, window, header);
            SendKeys.SendWait("^f");
            Thread.Sleep(450);
            panel = SearchPanel(handle, window, scale);
            if (panel.IsEmpty) throw new InvalidOperationException("no-search-panel");
        }
        uint started = InputTick();
        var entries = Scan(handle, window, panel, "11");
        if (!entries.Any(marker => marker.Label == account))
        {
            if (!entries.Any(marker => marker.Label == "搜索") || !entries.Any(marker => marker.Label == "公众号") ||
                !entries.Any(marker => marker.Label == "文章") || panel.Height > 220 * scale ||
                SearchPanel(handle, window, scale) != panel || InputTick() != started)
                throw new InvalidOperationException("unverified-search-panel");
            CheckArea(handle, window, panel);
            SendKeys.SendWait(account);
            started = InputTick();
            Thread.Sleep(1000);
            panel = SearchPanel(handle, window, scale);
            if (panel.IsEmpty) throw new InvalidOperationException("results-not-visible");
        }
        var results = Scan(handle, window, panel, "6");
        var sections = results.Where(marker => marker.Label == "公众号" && marker.Exact).ToArray();
        if (sections.Length != 1) throw new InvalidOperationException("account-section-not-unique");
        var heading = sections[0].Area;
        var row = Rectangle.FromLTRB(heading.Left + (int)(36 * scale), heading.Bottom + (int)(15 * scale),
            panel.Right - 10, Math.Min(panel.Bottom, heading.Bottom + (int)(68 * scale)));
        if (row.Height < 25 * scale || !panel.Contains(row)) throw new InvalidOperationException("row-unavailable");
        var matches = Scan(handle, window, panel, "11", row).Where(marker => marker.Label == account && marker.Exact).ToArray();
        if (matches.Length != 1) throw new InvalidOperationException("account-not-unique");
        Rectangle name = matches[0].Area;
        var repeat = Scan(handle, window, panel, "11", row);
        if (!repeat.Any(marker => marker.Exact && marker.Label == account && marker.Area == name) ||
            InputTick() != started || SearchPanel(handle, window, scale) != panel)
            throw new InvalidOperationException("result-changed");
        var point = new Point(name.Left + name.Width / 2, name.Top + name.Height / 2);
        CheckArea(handle, window, panel);
        if (!SetCursorPos(point.X, point.Y) || Cursor.Position != point || GetForegroundWindow() != handle ||
            SearchPanel(handle, window, scale) != panel) throw new InvalidOperationException("point-unavailable");
        mouse_event(6, 0, 0, 0, UIntPtr.Zero);
    }
}
