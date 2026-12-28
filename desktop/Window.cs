using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Windows.Automation;

internal record DesktopProfile(string UserSid, string Executable, string WindowClass,
                               Dictionary<string, string> Controls)
{
    public bool Standalone => WindowClass == "Chrome_WidgetWin_0" &&
        string.Equals(Path.GetFileName(Executable), "WeChatAppEx.exe", StringComparison.OrdinalIgnoreCase);
}

internal sealed class Window
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr awareness);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint relation);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out NativeRect bounds);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    private readonly IntPtr handle;
    private readonly int processId;
    private readonly DesktopProfile profile;
    public AutomationElement Root { get; }
    public bool Standalone => profile.Standalone;

    public static void InitializeDpi()
    {
        if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) throw new InvalidOperationException();
    }

    public static void ValidateProfile(DesktopProfile profile)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!Environment.UserInteractive || identity.User?.Value != profile.UserSid ||
            !Path.IsPathFullyQualified(profile.Executable) || !File.Exists(profile.Executable) ||
            string.IsNullOrWhiteSpace(profile.WindowClass)) throw new InvalidOperationException();
    }

    public static Window FromArticle(ArticlePage page) => FromBrowser(CatalogNavigation.ActivateArticle(page));

    public static Window FromBrowser(AutomationElement root)
    {
        using var process = Process.GetProcessById(root.Current.ProcessId);
        using var identity = WindowsIdentity.GetCurrent();
        var profile = new DesktopProfile(identity.User?.Value ?? "", process.MainModule?.FileName ?? "", root.Current.ClassName, new());
        if (!profile.Standalone) throw new InvalidOperationException("unexpected-browser");
        var window = new Window(profile, new IntPtr(root.Current.NativeWindowHandle));
        if (!Automation.Compare(window.Root, root)) throw new InvalidOperationException("browser-changed");
        return window;
    }

    public Window(DesktopProfile profile) : this(profile, GetForegroundWindow()) => EnsureActive();

    private Window(DesktopProfile profile, IntPtr handle)
    {
        this.profile = profile;
        ValidateProfile(profile);
        this.handle = handle;
        if (handle == IntPtr.Zero) throw new InvalidOperationException();
        Root = AutomationElement.FromHandle(handle);
        processId = Root.Current.ProcessId;
        using var owner = Process.GetProcessById(processId);
        if (owner.ProcessName is not ("Weixin" or "WeChat" or "WeixinAppEx" or "WeChatAppEx") ||
            !string.Equals(owner.MainModule?.FileName, profile.Executable, StringComparison.OrdinalIgnoreCase) ||
            owner.SessionId != Process.GetCurrentProcess().SessionId || Root.Current.ClassName != profile.WindowClass)
            throw new InvalidOperationException();
        EnsureAvailable();
    }

    // UI Automation can address a specific browser even when another program has focus.
    // Screen pixels and physical input still require EnsureActive / EnsureClear.
    public void EnsureAvailable()
    {
        if (GetWindowThreadProcessId(handle, out var current) == 0 || current != processId ||
            Root.Current.NativeWindowHandle != handle || Root.Current.IsOffscreen || !Root.Current.IsEnabled ||
            !HasVisibleArea(handle))
            throw new InvalidOperationException("browser-changed");
    }

    public void EnsureActive()
    {
        EnsureAvailable();
        if (GetForegroundWindow() != handle)
            throw new InvalidOperationException("foreground-changed");
    }

    public string Id(string role)
    {
        if (!profile.Controls.TryGetValue(role, out var id) || string.IsNullOrWhiteSpace(id))
            throw new InvalidOperationException();
        return id;
    }

    public AutomationElement? Find(AutomationElement parent, string role)
    {
        var elements = parent.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.AutomationIdProperty, Id(role)));
        return elements.Cast<AutomationElement>().SingleOrDefault();
    }

    public AutomationElement Require(AutomationElement parent, string role) =>
        Find(parent, role) ?? throw new InvalidOperationException();

    public IEnumerable<AutomationElement> Rows(AutomationElement parent, string prefixRole)
    {
        string prefix = Id(prefixRole);
        return parent.FindAll(TreeScope.Descendants, Condition.TrueCondition).Cast<AutomationElement>()
            .Where(element => element.Current.AutomationId.StartsWith(prefix, StringComparison.Ordinal) &&
                              element.Current.AutomationId.Length > prefix.Length);
    }

    public static string Text(AutomationElement element)
    {
        var text = element.Current.Name?.Trim();
        if (string.IsNullOrEmpty(text) && element.TryGetCurrentPattern(ValuePattern.Pattern, out var value))
            text = ((ValuePattern)value).Current.Value?.Trim();
        if (string.IsNullOrEmpty(text))
        {
            var children = element.FindAll(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text));
            text = string.Join("\n", children.Cast<AutomationElement>().Select(child => child.Current.Name)).Trim();
        }
        return !string.IsNullOrWhiteSpace(text) ? text : throw new InvalidOperationException();
    }

    public void Invoke(AutomationElement control)
    {
        EnsureActive();
        if (!control.Current.IsEnabled || control.Current.IsOffscreen) throw new InvalidOperationException();
        ((InvokePattern)control.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
    }

    internal static bool HasVisibleArea(IntPtr window) => IsWindowVisible(window) &&
        GetWindowRect(window, out var rect) && rect.Right > rect.Left && rect.Bottom > rect.Top;

    public static Rectangle VisibleBounds(AutomationElement element)
    {
        var rect = element.Current.BoundingRectangle;
        if (element.Current.IsOffscreen || rect.IsEmpty || rect.Width < 1 || rect.Height < 1)
            throw new InvalidOperationException("bounds-unavailable");
        return Rectangle.FromLTRB((int)Math.Floor(rect.Left), (int)Math.Floor(rect.Top),
            (int)Math.Ceiling(rect.Right), (int)Math.Ceiling(rect.Bottom));
    }

    public void EnsureClear(Rectangle area)
    {
        EnsureActive();
        if (!VisibleBounds(Root).Contains(area) || !System.Windows.Forms.Screen.FromRectangle(area).Bounds.Contains(area))
            throw new InvalidOperationException("region-outside-window");
        const uint previousWindow = 3;
        var visited = new HashSet<IntPtr>();
        for (var other = GetWindow(handle, previousWindow); other != IntPtr.Zero; other = GetWindow(other, previousWindow))
        {
            if (!visited.Add(other)) throw new InvalidOperationException("window-order-changed");
            if (!IsWindowVisible(other)) continue;
            if (!GetWindowRect(other, out var rect) || area.IntersectsWith(Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom)))
                throw new InvalidOperationException("region-obscured");
        }
    }
}
