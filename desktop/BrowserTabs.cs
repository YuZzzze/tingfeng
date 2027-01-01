using System;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;

internal static class BrowserTabs
{
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr handle, IntPtr dc, uint flags);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr handle, out Rectangle rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr handle, ref Point point);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool PostMessage(IntPtr handle, uint message, IntPtr key, IntPtr data);

    internal record Tab(string Key, AutomationElement Element, bool Active);

    private static bool IsActive(AutomationElement tab) => tab.FindFirst(TreeScope.Descendants,
        new PropertyCondition(AutomationElement.ClassNameProperty, "AppMenuButton")) != null;

    private static string Scope(AutomationElement root)
    {
        var info = root.Current;
        using var process = Process.GetProcessById(info.ProcessId);
        return $"{process.Id}:{process.StartTime.ToUniversalTime().Ticks}:{info.NativeWindowHandle}";
    }

    private static string Key(string scope, AutomationElement element)
    {
        string identity = scope + ":" + string.Join(':', element.GetRuntimeId());
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(identity)));
    }

    private static Tab[] ReadTabs(AutomationElement root, string scope) => root.FindAll(TreeScope.Descendants,
        new PropertyCondition(AutomationElement.ClassNameProperty, "Tab")).Cast<AutomationElement>()
        .Select(element => new Tab(Key(scope, element), element, IsActive(element))).ToArray();

    internal record View(string? TabKey, string ContentKey, bool Single);

    // A focus transition may rebuild the content container. A real tab key
    // includes the process start time, HWND and tab runtime ID. Without a tab
    // key, only the original single content container can identify the view.
    internal static bool StillSelected(AutomationElement root, View expected)
    {
        var current = ActiveView(root);
        if (current == null) return false;
        if (expected.TabKey != null) return current.TabKey == expected.TabKey;
        return expected.Single && current.Single && current.ContentKey == expected.ContentKey;
    }

    internal static bool PostRefresh(AutomationElement root, View view)
    {
        var handle = new IntPtr(root.Current.NativeWindowHandle);
        if (handle == IntPtr.Zero || !Window.HasVisibleArea(handle) || !root.Current.IsEnabled || root.Current.IsOffscreen ||
            !StillSelected(root, view)) return false;
        const uint keyDown = 0x100, keyUp = 0x101;
        const int refreshKey = 0x74;
        return PostMessage(handle, keyDown, refreshKey, 0x3F0001) &&
            PostMessage(handle, keyUp, refreshKey, unchecked((int)0xC03F0001));
    }

    internal static View? ActiveView(AutomationElement root)
    {
        if (root.Current.IsOffscreen || !root.Current.IsEnabled) return null;
        var scope = Scope(root);
        var tabs = ReadTabs(root, scope);
        var active = tabs.SingleOrDefault(tab => tab.Active);
        if (tabs.Length > 0 && active == null) return null;
        if (tabs.Length == 0 && root.FindFirst(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ClassNameProperty, "TabStripRegionView")) == null) return null;
        var content = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ClassNameProperty, "BrowserContentsContainerView"))
            .Cast<AutomationElement>().SingleOrDefault(view => !view.Current.IsOffscreen);
        return content == null ? null : new View(active?.Key, Key(scope + ":content", content), tabs.Length <= 1);
    }

    public static Tab[] Snapshot(Window window)
    {
        window.EnsureAvailable();
        var scope = Scope(window.Root);
        var tabs = ReadTabs(window.Root, scope);
        if (tabs.Length == 0 && window.Standalone && window.Root.FindFirst(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ClassNameProperty, "TabStripRegionView")) != null &&
            (CatalogNavigation.ProfileDocument(window.Root) != null || ArticlePage.InWindow(window.Root, CatalogNavigation.Account) != null))
            return [new Tab("single:" + scope, window.Root, true)];
        if (tabs.Count(tab => tab.Active) != 1 || tabs.Select(tab => tab.Key).Distinct().Count() != tabs.Length)
            throw new InvalidOperationException("ambiguous-tab-strip");
        return tabs;
    }

    internal static string Normalize(string label) => Regex.Replace(label.Normalize(), @"\s+", "");

    private static Rectangle ClientArea(Window window)
    {
        window.EnsureAvailable();
        var handle = new IntPtr(window.Root.Current.NativeWindowHandle);
        var origin = Point.Empty;
        if (!GetClientRect(handle, out var area) || !ClientToScreen(handle, ref origin) ||
            area.Width is <= 0 or > 8192 || area.Height is <= 0 or > 8192)
            throw new InvalidOperationException("browser-area-unconfirmed");
        area.Offset(origin);
        return area;
    }

    private static void CopyTab(Window window, Rectangle bounds, Bitmap image)
    {
        using var graphics = Graphics.FromImage(image);
        // Even a foreground browser may be partially covered by another window.
        // Use the same verified browser surface for all tab-label OCR.
        var area = ClientArea(window);
        if (!area.Contains(bounds)) throw new InvalidOperationException("tab-outside-browser");
        using var frame = new Bitmap(area.Width, area.Height);
        using (var surface = Graphics.FromImage(frame))
        {
            var dc = surface.GetHdc();
            try
            {
                const uint clientOnly = 1, renderFullContent = 2;
                if (!PrintWindow(new IntPtr(window.Root.Current.NativeWindowHandle), dc, clientOnly | renderFullContent))
                    throw new InvalidOperationException("tab-render-failed");
            }
            finally { surface.ReleaseHdc(dc); }
        }
        if (ClientArea(window) != area) throw new InvalidOperationException("browser-moved");
        bounds.Offset(-area.Left, -area.Top);
        graphics.DrawImage(frame, new Rectangle(Point.Empty, image.Size), bounds, GraphicsUnit.Pixel);
    }

    private static string ReadLabel(Window window, Rectangle bounds, string tesseract)
    {
        if (bounds.Width < 3 * bounds.Height || bounds.Height < 12 || bounds.Height > 180 || bounds.Width > 4096)
            throw new InvalidOperationException("tab-size-unconfirmed");
        using var image = new Bitmap(bounds.Width, bounds.Height);
        CopyTab(window, bounds, image);
        int offset = bounds.Height + 1;
        using var enlarged = new Bitmap((bounds.Width - offset) * 2, bounds.Height * 2);
        using (var graphics = Graphics.FromImage(enlarged))
            graphics.DrawImage(image, new Rectangle(Point.Empty, enlarged.Size),
                new Rectangle(offset, 0, bounds.Width - offset, bounds.Height), GraphicsUnit.Pixel);
        var words = CatalogSearch.Read(enlarged, "7", tesseract).Split('\n')
            .Select(line => line.TrimEnd('\r').Split('\t')).Where(parts => parts.Length == 12 && parts[0] == "5");
        return Normalize(string.Concat(words.Select(parts => parts[11])));
    }

    private static string Label(Window window, AutomationElement tab, Rectangle bounds, string tesseract)
    {
        string label = Normalize(tab.Current.Name);
        return label.Length != 0 ? label : ReadLabel(window, bounds, tesseract);
    }

    public static string? Select(Window window, string title, string tesseract, Action? recheck = null)
    {
        var inactive = Snapshot(window).Where(tab => !tab.Active);
        var expected = Normalize(title);
        uint tick = CatalogSearch.InputTick();
        Tab? match = null;
        Rectangle area = Rectangle.Empty;
        bool uncertain = false;
        foreach (var tab in inactive)
        {
            if (tab.Element.Current.IsOffscreen || !tab.Element.Current.IsEnabled) { uncertain = true; continue; }
            var bounds = Window.VisibleBounds(tab.Element);
            var label = Label(window, tab.Element, bounds, tesseract);
            if (label.Length == 0 || label.Contains('…') || label.Contains("...") ||
                (label != expected && (label.Contains(expected) || expected.StartsWith(label, StringComparison.Ordinal))))
                uncertain = true;
            if (label != expected) continue;
            if (match != null) throw new InvalidOperationException("ambiguous-tab");
            match = tab;
            area = bounds;
        }
        if (match == null)
        {
            if (uncertain) throw new InvalidOperationException("tab-title-unknown");
            return null;
        }
        if (Label(window, match.Element, area, tesseract) != expected) throw new InvalidOperationException("tab-changed");
        recheck?.Invoke();
        Select(window, match.Element, area, tick);
        return match.Key;
    }

    internal static void SelectKnown(Window window, Tab tab)
    {
        if (tab.Active) return;
        uint tick = CatalogSearch.InputTick();
        Select(window, tab.Element, Window.VisibleBounds(tab.Element), tick);
    }

    private static void Select(Window window, AutomationElement match, Rectangle area, uint tick)
    {
        if (!match.Current.IsEnabled || Window.VisibleBounds(match) != area || IsActive(match) ||
            CatalogSearch.InputTick() != tick) throw new InvalidOperationException("tab-changed");
        window.EnsureAvailable();
        if (match.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var selection))
            ((SelectionItemPattern)selection).Select();
        else if (match.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke))
            ((InvokePattern)invoke).Invoke();
        else
        {
            if (CatalogNavigation.IsForeground(window.Root))
            {
                try
                {
                    CatalogSearch.ClickTab(window, area);
                    return;
                }
                catch (InvalidOperationException error) when (error.Message == "region-obscured")
                {
                    // EnsureClear rejected the screen click before moving the cursor.
                    // Only the HWND-bound path below is safe through an overlay.
                }
            }
            // Some WeChat builds expose neither UIA action. Address the tab on this HWND
            // only, without moving the cursor or sending input to the foreground program.
            var client = ClientArea(window);
            var handle = new IntPtr(window.Root.Current.NativeWindowHandle);
            if (!client.Contains(area) || area.Width < 3 * area.Height || area.Top - client.Top > area.Height * 2 ||
                !Snapshot(window).Any(tab => !tab.Active && Automation.Compare(tab.Element, match)) ||
                ClientArea(window) != client || Window.VisibleBounds(match) != area || CatalogSearch.InputTick() != tick)
                throw new InvalidOperationException("tab-changed");
            int x = area.Left + area.Width / 2 - client.Left;
            int y = area.Top + area.Height / 2 - client.Top;
            var position = new IntPtr((y << 16) | x);
            const uint leftDown = 0x201, leftUp = 0x202;
            if (!PostMessage(handle, leftDown, 1, position) || !PostMessage(handle, leftUp, 0, position))
                throw new InvalidOperationException("tab-selection-failed");
        }
    }
}
