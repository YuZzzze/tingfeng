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
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class CatalogSearch(string account, string tesseract)
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam,
        uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GuiThread info);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern uint SendInput(uint count, KeyboardInput[] inputs, int size);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    private delegate bool EnumProc(IntPtr window, IntPtr data);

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

    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThread
    {
        public uint Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Bounds CaretBounds;
    }

    // INPUT's union is as large as MOUSEINPUT, even when sending a KEYBDINPUT.
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyboardInput
    {
        public uint Type;
        public Key Data;
        public uint Padding1, Padding2;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Key
    {
        public ushort Code, Scan;
        public uint Flags, Time;
        public UIntPtr Extra;
    }

    private static readonly int[] ModifiersAndButtons = [1, 2, 4, 5, 6, 0x10, 0x11, 0x12, 0x5b, 0x5c];

    internal static void CheckInput(IntPtr window, uint tick, IntPtr popup = default, bool typing = false)
    {
        uint thread = GetWindowThreadProcessId(window, out _);
        var info = new GuiThread { Size = (uint)Marshal.SizeOf<GuiThread>() };
        if (thread == 0 || !GetGUIThreadInfo(thread, ref info) || info.Active != window || !IsWindowEnabled(window) ||
            info.MenuOwner != IntPtr.Zero || info.MoveSize != IntPtr.Zero ||
            ModifiersAndButtons.Any(key => GetAsyncKeyState(key) < 0) ||
            GetForegroundWindow() != window || InputTick() != tick)
            throw new InvalidOperationException("input-changed");
        // A Qt popup can own capture. Only allow the verified dropdown and
        // the main window that opened it, never an unrelated drag or popup.
        if (info.Capture != IntPtr.Zero && (popup == IntPtr.Zero ||
            (info.Capture != window && GetAncestor(info.Capture, 2) != popup)))
            throw new InvalidOperationException("input-changed");
        // Only type after the search dropdown has actually opened.
        if (typing && (info.Focus == IntPtr.Zero || GetAncestor(info.Focus, 2) != window))
            throw new InvalidOperationException("search-focus-missing");
    }

    private static void SendKeysToWechat(params KeyboardInput[] keys)
    {
        if (SendInput((uint)keys.Length, keys, Marshal.SizeOf<KeyboardInput>()) != keys.Length)
            throw new InvalidOperationException("input-failed");
    }

    private static KeyboardInput KeyEvent(Keys key, bool up = false) =>
        new() { Type = 1, Data = new Key { Code = (ushort)key, Flags = up ? 2u : 0u } };

    private void TypeAccount(IntPtr handle, Rectangle window, double scale, Popup popup, uint tick)
    {
        const uint keyUp = 2, unicode = 4;
        static KeyboardInput Character(char scan, uint flags) =>
            new() { Type = 1, Data = new Key { Scan = scan, Flags = flags } };
        var keys = account.SelectMany(c => new[] { Character(c, unicode), Character(c, unicode | keyUp) }).ToArray();
        if (WindowArea(handle) != window || SearchPanel(handle, window, scale) != popup)
            throw new InvalidOperationException("unverified-search-panel");
        CheckInput(handle, tick, popup.Handle, typing: true);
        SendKeysToWechat(keys);
    }

    private static IntPtr[] MainWindows()
    {
        int session = Process.GetCurrentProcess().SessionId;
        var owners = Process.GetProcessesByName("Weixin").Where(process => process.SessionId == session)
            .Select(process => process.Id).ToHashSet();
        var found = new List<IntPtr>();
        EnumWindows((window, _) =>
        {
            GetWindowThreadProcessId(window, out int processId);
            if (!owners.Contains(processId)) return true;
            var cls = new StringBuilder(160);
            GetClassName(window, cls, cls.Capacity);
            if (!cls.ToString().EndsWith("QWindowIcon", StringComparison.Ordinal)) return true;
            var title = new StringBuilder(160);
            if (GetWindowText(window, title, title.Capacity) <= 0 || title.ToString() != "微信") return true;
            found.Add(window);
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    internal static void RequireResponsive(IntPtr window)
    {
        const uint wmNull = 0, block = 1, abortIfHung = 2, errorOnExit = 0x20;
        if (SendMessageTimeout(window, wmNull, IntPtr.Zero, IntPtr.Zero, block | abortIfHung | errorOnExit,
            500, out _) == IntPtr.Zero) throw new InvalidOperationException("wechat-not-responding");
    }

    public static IntPtr FocusMain(uint tick)
    {
        var handles = MainWindows();
        if (handles.Length != 1) throw new InvalidOperationException("wechat-main-not-unique");
        IntPtr handle = handles[0];
        // Keep the helper's input queue independent. If Windows declines the
        // foreground request, leave the user's active window and settings alone.
        RequireResponsive(handle);
        if (InputTick() != tick || !IsWindowEnabled(handle)) throw new InvalidOperationException("input-changed");
        if (IsIconic(handle) || !IsWindowVisible(handle))
        {
            ShowWindowAsync(handle, IsIconic(handle) ? 9 : 5);
            for (int i = 0; i < 12 && (IsIconic(handle) || !IsWindowVisible(handle)); i++) Thread.Sleep(75);
            RequireResponsive(handle);
        }
        if (InputTick() != tick) throw new InvalidOperationException("input-changed");
        if (GetForegroundWindow() != handle)
        {
            SetForegroundWindow(handle);
            for (int i = 0; i < 12 && GetForegroundWindow() != handle; i++) Thread.Sleep(75);
            RequireResponsive(handle);
        }
        // Windows may report the foreground HWND before Qt has painted the header.
        Thread.Sleep(250);
        if (InputTick() != tick) throw new InvalidOperationException("input-changed");
        if (GetForegroundWindow() != handle || IsIconic(handle) || !IsWindowVisible(handle))
            throw new InvalidOperationException("activation-failed");
        return handle;
    }

    private static Rectangle WindowArea(IntPtr window)
    {
        Bounds bounds;
        if (window == IntPtr.Zero || GetForegroundWindow() != window || !GetWindowRect(window, out bounds))
            throw new InvalidOperationException("window-changed");
        return Rectangle.FromLTRB(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom);
    }

    private readonly record struct Popup(IntPtr Handle, Rectangle Area);

    private static Popup SearchPanel(IntPtr window, Rectangle expected, double scale)
    {
        var point = new Point(expected.Left + (int)(175 * scale), expected.Top + (int)(95 * scale));
        IntPtr popup = GetAncestor(WindowFromPoint(point), 2);
        int parentProcess, popupProcess;
        GetWindowThreadProcessId(window, out parentProcess);
        GetWindowThreadProcessId(popup, out popupProcess);
        if (popup == IntPtr.Zero || popup == window || popupProcess != parentProcess) return default;
        Bounds rect;
        var name = new StringBuilder(160);
        GetClassName(popup, name, name.Capacity);
        if (!name.ToString().EndsWith("QWindowToolSaveBits") || !GetWindowRect(popup, out rect)) return default;
        var panel = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
        if (panel.Width < 250 * scale || panel.Width > 480 * scale || panel.Height < 64 * scale ||
            Math.Abs(panel.Left - expected.Left - 100 * scale) > 30 * scale ||
            Math.Abs(panel.Top - expected.Top - 60 * scale) > 24 * scale) return default;
        // The 320-DIP popup can be reported with or without the Qt shadow.
        // Removing a shadow twice clips the first characters of the group title.
        int inset = (int)Math.Clamp((panel.Width - 320 * scale) / 2, 4 * scale, 17 * scale);
        panel.Inflate(-inset, -inset);
        return new Popup(popup, Rectangle.Intersect(expected, panel));
    }

    private static void CheckArea(IntPtr window, Rectangle expected, Rectangle region)
    {
        if (WindowArea(window) != expected || !expected.Contains(region)) throw new InvalidOperationException("window-changed");
        var panel = SearchPanel(window, expected, GetDpiForWindow(window) / 96.0);
        if (panel == default || !panel.Area.Contains(region)) throw new InvalidOperationException("result-changed");
        for (int top = region.Top; top < region.Bottom; top += 20)
        for (int left = region.Left; left < region.Right; left += 20)
        {
            var hit = WindowFromPoint(new Point(left, top));
            if (GetAncestor(hit, 2) != panel.Handle) throw new InvalidOperationException("region-obscured");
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
        using var png = new MemoryStream();
        image.Save(png, ImageFormat.Png);
        using var worker = Process.Start(start) ?? throw new InvalidOperationException("ocr-start-failed");
        async Task WriteInput()
        {
            await worker.StandardInput.BaseStream.WriteAsync(png.GetBuffer().AsMemory(0, (int)png.Length));
            worker.StandardInput.Close();
        }
        try
        {
            var output = worker.StandardOutput.ReadToEndAsync();
            worker.BeginErrorReadLine();
            // A stalled OCR worker can stop reading stdin before WaitForExit.
            Task.WhenAll(WriteInput(), output, worker.WaitForExitAsync())
                .WaitAsync(TimeSpan.FromSeconds(8)).GetAwaiter().GetResult();
            if (worker.ExitCode != 0) throw new InvalidOperationException("ocr-failed");
            return output.Result;
        }
        catch (TimeoutException)
        {
            if (!worker.HasExited) worker.Kill();
            throw new InvalidOperationException("ocr-timeout");
        }
    }

    private readonly record struct TextLine(string Text, Rectangle Area);

    private TextLine[] Scan(IntPtr handle, Rectangle window, Rectangle region, string mode)
    {
        CheckArea(handle, window, region);
        using var image = new Bitmap(region.Width, region.Height);
        using (var graphics = Graphics.FromImage(image))
            graphics.CopyFromScreen(region.Location, Point.Empty, region.Size);
        CheckArea(handle, window, region);
        using var enlarged = new Bitmap(region.Width * 2, region.Height * 2);
        using (var graphics = Graphics.FromImage(enlarged))
        {
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.DrawImage(image, 0, 0, enlarged.Width, enlarged.Height);
        }
        // Preserve entire OCR lines so neither a longer account name nor a
        // web suggestion containing the requested text qualifies as a match.
        var words = Read(enlarged, mode, tesseract).Split('\n')
            .Select(row => row.TrimEnd('\r').Split('\t'))
            .Where(fields => fields.Length == 12 && fields[0] == "5" && !string.IsNullOrWhiteSpace(fields[11]));
        var lines = new List<TextLine>();
        foreach (var group in words.GroupBy(fields => (fields[1], fields[2], fields[3], fields[4])))
        {
            var bounds = group.Select(fields => new Rectangle(int.Parse(fields[6]), int.Parse(fields[7]),
                int.Parse(fields[8]), int.Parse(fields[9]))).Aggregate(Rectangle.Union);
            var area = new Rectangle(region.Left + bounds.X / 2, region.Top + bounds.Y / 2,
                bounds.Width / 2, bounds.Height / 2);
            lines.Add(new TextLine(string.Concat(group.Select(fields => fields[11].Trim())), area));
        }
        CheckArea(handle, window, region);
        return lines.ToArray();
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

    private Popup WaitForPanel(IntPtr handle, Rectangle window, double scale, uint tick, Popup previous)
    {
        // WM_NULL may succeed even when the search UI has stopped responding.
        // Require a real change after each gesture, never repeat the gesture.
        // Qt may repaint results in place without changing the HWND or size.
        bool results = previous != default;
        var elapsed = Stopwatch.StartNew();
        Thread.Sleep(results ? 1000 : 450);
        while (elapsed.ElapsedMilliseconds < (results ? 3000 : 2450))
        {
            if (WindowArea(handle) != window || InputTick() != tick)
                throw new InvalidOperationException("result-changed");
            var panel = SearchPanel(handle, window, scale);
            if (!panel.Area.IsEmpty && (!results || panel.Area.Height >= 80 * scale))
            {
                RequireResponsive(handle);
                RequireResponsive(panel.Handle);
                if (panel != previous || !EmptyMenu(handle, window, panel.Area, scale)) return panel;
            }
            Thread.Sleep(200);
        }
        RequireResponsive(handle);
        throw new InvalidOperationException(results ? "results-not-visible" : "no-search-panel");
    }

    private bool EmptyMenu(IntPtr handle, Rectangle window, Rectangle panel, double scale)
    {
        // A tall panel already contains results. A matching name in a different
        // section is neither required nor sufficient to select the account.
        if (panel.Height > 220 * scale) return false;
        var lines = Scan(handle, window, panel, "11");
        bool Contains(string text) => lines.Any(line => line.Text.Contains(text));
        return !Contains(account) && Contains("搜索") && Contains("文章") && Contains("公众号");
    }

    private static uint ClickAccount(IntPtr handle, Rectangle window, double scale, Popup popup, Rectangle label, uint tick)
    {
        var point = new Point(label.Left + label.Width / 2, label.Top + label.Height / 2);
        RequireResponsive(handle);
        RequireResponsive(popup.Handle);
        CheckArea(handle, window, popup.Area);
        CheckInput(handle, tick, popup.Handle);
        if (SearchPanel(handle, window, scale) != popup || !popup.Area.Contains(label) ||
            GetAncestor(WindowFromPoint(point), 2) != popup.Handle)
            throw new InvalidOperationException("point-unavailable");

        uint moveTime = unchecked((uint)Environment.TickCount);
        if (!SetCursorPos(point.X, point.Y) || Cursor.Position != point ||
            WindowArea(handle) != window || SearchPanel(handle, window, scale) != popup ||
            GetAncestor(WindowFromPoint(point), 2) != popup.Handle)
            throw new InvalidOperationException("point-unavailable");
        // Only the helper's own cursor move may advance the input timestamp.
        if (InputTick() == moveTime) tick = moveTime;
        CheckInput(handle, tick, popup.Handle);
        if (Cursor.Position != point) throw new InvalidOperationException("input-changed");
        mouse_event(6, 0, 0, 0, UIntPtr.Zero);
        return InputTick();
    }

    private Rectangle AccountName(IntPtr handle, Rectangle window, Rectangle panel, double scale)
    {
        // Start with the original full menu scan. If it misses the label,
        // isolate the left column so long web suggestions don't merge with it.
        var sections = Scan(handle, window, panel, "6").Where(line => line.Text == "公众号").ToArray();
        if (sections.Length == 0)
        {
            var margin = new Rectangle(panel.Left, panel.Top, Math.Min(panel.Width, (int)(100 * scale)), panel.Height);
            sections = Scan(handle, window, margin, "11").Where(line => line.Text == "公众号").ToArray();
        }
        if (sections.Length != 1) throw new InvalidOperationException("account-section-not-unique");
        var heading = sections[0].Area;
        if (heading.Left - panel.Left > 30 * scale) throw new InvalidOperationException("row-unavailable");

        // Crop before OCR. With the avatar and other sections in the same image,
        // Tesseract can merge the icon into the name or misread highlighted text.
        var row = Rectangle.FromLTRB(heading.Left + (int)(38 * scale), heading.Bottom + (int)(15 * scale),
            panel.Right - (int)(12 * scale), Math.Min(panel.Bottom, heading.Bottom + (int)(68 * scale)));
        if (row.Width < 80 * scale || row.Height < 25 * scale || !panel.Contains(row))
            throw new InvalidOperationException("row-unavailable");
        var matches = Scan(handle, window, row, "7");
        if (matches.Length != 1 || matches[0].Text != account || matches[0].Area.Left - row.Left > 16 * scale)
            throw new InvalidOperationException("account-not-unique");
        return matches[0].Area;
    }

    public uint SelectAccount(IntPtr handle, uint tick)
    {
        if (!Path.IsPathFullyQualified(tesseract) || !File.Exists(tesseract) ||
            !string.Equals(Path.GetFileName(tesseract), "tesseract.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("ocr-unconfigured");
        var window = WindowArea(handle);
        double scale = GetDpiForWindow(handle) / 96.0;
        if (scale < 1 || window.Width < 650 * scale || window.Height < 440 * scale)
            throw new InvalidOperationException("unexpected-window-size");
        var popup = SearchPanel(handle, window, scale);
        bool openedHere = popup == default;
        if (openedHere)
        {
            // Use Weixin's own shortcut. No image recognition or mouse click
            // is needed to focus search. A shortcut alone never authorizes typing.
            RequireResponsive(handle);
            CheckInput(handle, tick);
            SendKeysToWechat(KeyEvent(Keys.ControlKey), KeyEvent(Keys.F),
                KeyEvent(Keys.F, up: true), KeyEvent(Keys.ControlKey, up: true));
            tick = InputTick();
            popup = WaitForPanel(handle, window, scale, tick, default);
        }
        else RequireResponsive(popup.Handle);
        if (EmptyMenu(handle, window, popup.Area, scale))
        {
            if (!openedHere) throw new InvalidOperationException("unverified-search-panel");
            RequireResponsive(handle);
            RequireResponsive(popup.Handle);
            CheckArea(handle, window, popup.Area);
            TypeAccount(handle, window, scale, popup, tick);
            tick = InputTick();
            popup = WaitForPanel(handle, window, scale, tick, popup);
        }
        var name = AccountName(handle, window, popup.Area, scale);
        if (AccountName(handle, window, popup.Area, scale) != name ||
            InputTick() != tick || SearchPanel(handle, window, scale) != popup)
            throw new InvalidOperationException("result-changed");
        tick = ClickAccount(handle, window, scale, popup, name, tick);
        // The click has already been sent. Only observe dismissal here. The
        // original tick still guards any subsequent action in the chat window.
        for (int attempt = 0; attempt < 10; attempt++)
        {
            Thread.Sleep(150);
            if (!IsWindowVisible(popup.Handle)) return tick;
        }
        throw new InvalidOperationException("search-still-open");
    }
}
