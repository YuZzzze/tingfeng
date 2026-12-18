using System;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;

internal static class BrowserTabs
{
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
        window.EnsureActive();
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

    private static string Normalize(string label) => Regex.Replace(label.Normalize(), @"\s+", "");

    private static string ReadLabel(Window window, Rectangle bounds, string tesseract)
    {
        if (bounds.Width < 3 * bounds.Height || bounds.Height < 12 || bounds.Height > 180 || bounds.Width > 4096)
            throw new InvalidOperationException("tab-size-unconfirmed");
        window.EnsureClear(bounds);
        using var image = new Bitmap(bounds.Width, bounds.Height);
        using (var graphics = Graphics.FromImage(image)) graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
        window.EnsureClear(bounds);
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

    public static bool Select(Window window, string title, string tesseract)
    {
        var inactive = Snapshot(window).Where(tab => !tab.Active).Select(tab => tab.Element);
        var expected = Normalize(title);
        uint tick = CatalogSearch.InputTick();
        AutomationElement? match = null;
        Rectangle area = Rectangle.Empty;
        bool uncertain = false;
        foreach (var tab in inactive)
        {
            if (tab.Current.IsOffscreen || !tab.Current.IsEnabled) { uncertain = true; continue; }
            var bounds = Window.VisibleBounds(tab);
            var label = Label(window, tab, bounds, tesseract);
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
            return false;
        }
        if (Label(window, match, area, tesseract) != expected) throw new InvalidOperationException("tab-changed");
        Select(window, match, area, tick);
        return true;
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
        window.EnsureActive();
        if (match.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var selection))
            ((SelectionItemPattern)selection).Select();
        else CatalogSearch.ClickTab(window, area);
    }
}
