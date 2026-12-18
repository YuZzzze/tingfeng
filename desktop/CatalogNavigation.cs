using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

internal static class CatalogNavigation
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);
    internal const string Account = "柚子小风";

    internal static bool IsForeground(AutomationElement root) => GetForegroundWindow() == new IntPtr(root.Current.NativeWindowHandle);

    private static AutomationElement[] Visible(AutomationElement parent, ControlType type, string name)
    {
        var filter = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, type),
            new PropertyCondition(AutomationElement.NameProperty, name));
        return parent.FindAll(TreeScope.Descendants, filter).Cast<AutomationElement>()
            .Where(element => !element.Current.IsOffscreen && !element.Current.BoundingRectangle.IsEmpty).ToArray();
    }

    internal static AutomationElement? ProfileDocument(AutomationElement root)
    {
        var documents = Visible(root, ControlType.Document, Account);
        if (documents.Length != 1) return null;
        var document = documents[0];
        var articles = Visible(document, ControlType.TabItem, "文章");
        if (Visible(document, ControlType.Text, Account).Length == 0 || articles.Length != 1 ||
            !articles[0].Current.ClassName.Contains("profile_details__tabs-item")) return null;
        return document;
    }

    private static AutomationElement Ancestor(AutomationElement element, AutomationElement limit, string className)
    {
        var walker = TreeWalker.RawViewWalker;
        for (var parent = walker.GetParent(element); parent != null && !Automation.Compare(parent, limit); parent = walker.GetParent(parent))
        {
            if (parent.Current.ClassName == className) return parent;
        }
        throw new InvalidOperationException("sidebar-not-verified");
    }

    public static AutomationElement ArticlesTab()
    {
        IntPtr handle = GetForegroundWindow();
        var root = AutomationElement.FromHandle(handle);
        var document = ProfileDocument(root) ?? throw new InvalidOperationException("missing-profile");
        var tab = Visible(document, ControlType.TabItem, "文章").Single();
        if (!tab.Current.ClassName.Split(' ').Contains("active"))
        {
            if (!tab.Current.IsEnabled || handle != GetForegroundWindow()) throw new InvalidOperationException("profile-changed");
            if (tab.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke)) ((InvokePattern)invoke).Invoke();
            else if (tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var select)) ((SelectionItemPattern)select).Select();
            else throw new InvalidOperationException("no-tab-action");
        }
        for (int attempt = 0; attempt < 20 && handle == GetForegroundWindow(); attempt++)
        {
            document = ProfileDocument(root);
            if (document != null && Visible(document, ControlType.TabItem, "文章").Single().Current.ClassName.Split(' ').Contains("active"))
                return document;
            Thread.Sleep(150);
        }
        throw new InvalidOperationException("article-tab-not-confirmed");
    }

    public static void OpenItem(AutomationElement document, ProfileArticles.Item item)
    {
        var root = AutomationElement.FromHandle(GetForegroundWindow());
        if (ProfileDocument(root) is not { } current || !Automation.Compare(document, current) ||
            !item.Button.Current.IsEnabled || item.Button.Current.IsOffscreen ||
            !item.Button.TryGetCurrentPattern(InvokePattern.Pattern, out var action) ||
            GetForegroundWindow() != new IntPtr(root.Current.NativeWindowHandle))
            throw new InvalidOperationException("article-not-in-view");
        ((InvokePattern)action).Invoke();
    }

    public static AutomationElement ActivateArticle(ArticlePage page)
    {
        var root = Ancestor(page.Document, AutomationElement.RootElement, "Chrome_WidgetWin_0");
        IntPtr handle = new IntPtr(root.Current.NativeWindowHandle);
        if (GetForegroundWindow() != handle)
        {
            SetForegroundWindow(handle);
            Thread.Sleep(300);
        }
        if (GetForegroundWindow() != handle || ArticlePage.InWindow(root, Account)?.Article != page.Article)
            throw new InvalidOperationException("article-not-active");
        return root;
    }

    private static bool DetachProfile(IntPtr main)
    {
        var root = AutomationElement.FromHandle(main);
        var document = ProfileDocument(root);
        if (document == null) return false;
        var browser = Ancestor(document, root, "Chrome_WidgetWin_0");
        var buttons = Visible(browser, ControlType.Button, "恢复").Where(element => element.Current.ClassName == "ImageButton").ToArray();
        if (buttons.Length != 1) throw new InvalidOperationException("restore-button-not-unique");
        var button = buttons[0];
        var toolbar = Ancestor(button, browser, "ToolbarView");
        if (Visible(toolbar, ControlType.Button, "搜一搜").Length != 1 || !button.Current.IsEnabled ||
            !button.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke) || GetForegroundWindow() != main ||
            ProfileDocument(root) is not { } current || !Automation.Compare(document, current))
            throw new InvalidOperationException("sidebar-changed");
        ((InvokePattern)invoke).Invoke();
        return true;
    }

    internal static IEnumerable<AutomationElement> Browsers(DesktopProfile? profile)
    {
        int session = Process.GetCurrentProcess().SessionId;
        var filter = new PropertyCondition(AutomationElement.ClassNameProperty, "Chrome_WidgetWin_0");
        var windows = AutomationElement.RootElement.FindAll(TreeScope.Children, filter);
        foreach (AutomationElement root in windows)
        {
            using var owner = Process.GetProcessById(root.Current.ProcessId);
            if (owner.ProcessName != "WeChatAppEx" || owner.SessionId != session) continue;
            if (profile != null && !string.Equals(owner.MainModule?.FileName, profile.Executable, StringComparison.OrdinalIgnoreCase)) continue;
            yield return root;
        }
    }

    private static void RestoreIfMinimized(AutomationElement root)
    {
        var handle = new IntPtr(root.Current.NativeWindowHandle);
        if (!IsIconic(handle)) return;
        ShowWindowAsync(handle, 9);
        for (int attempt = 0; attempt < 10 && (IsIconic(handle) || root.Current.IsOffscreen); attempt++) Thread.Sleep(100);
        if (IsIconic(handle) || root.Current.IsOffscreen) throw new InvalidOperationException("browser-minimized");
    }

    private static bool UseStandalone(DesktopProfile? profile, bool loading = false)
    {
        IntPtr selected = IntPtr.Zero;
        foreach (var root in Browsers(profile))
        {
            var target = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
                new PropertyCondition(AutomationElement.NameProperty, Account));
            if (root.FindFirst(TreeScope.Descendants, target) == null) continue;
            RestoreIfMinimized(root);
            var info = root.Current;
            if (info.IsOffscreen || !info.IsEnabled || ProfileDocument(root) == null)
            {
                if (loading) return false;
                throw new InvalidOperationException("existing-profile-not-ready");
            }
            selected = new IntPtr(info.NativeWindowHandle);
            break;
        }
        if (selected == IntPtr.Zero) return false;
        if (GetForegroundWindow() != selected)
        {
            SetForegroundWindow(selected);
            Thread.Sleep(250);
        }
        if (GetForegroundWindow() != selected || ProfileDocument(AutomationElement.FromHandle(selected)) == null)
            throw new InvalidOperationException("profile-not-active");
        return true;
    }

    private static bool FromOpenArticle(DesktopProfile? profile, string tesseract)
    {
        var publisher = new AndCondition(new PropertyCondition(AutomationElement.AutomationIdProperty, "js_name"),
            new PropertyCondition(AutomationElement.NameProperty, Account));
        ArticlePage? source = null;
        foreach (var root in Browsers(profile))
        {
            if (root.FindFirst(TreeScope.Descendants, publisher) == null) continue;
            RestoreIfMinimized(root);
            var page = ArticlePage.InWindow(root, Account) ?? throw new InvalidOperationException("article-not-ready");
            source ??= page;
            var window = Window.FromArticle(page);
            if (!BrowserTabs.Select(window, Account, tesseract)) continue;
            for (int attempt = 0; attempt < 20; attempt++)
            {
                Thread.Sleep(150);
                window.EnsureActive();
                if (ProfileDocument(window.Root) != null) return true;
            }
            throw new InvalidOperationException("profile-tab-not-confirmed");
        }
        if (source == null) return false;
        OpenPublisher(source);
        return true;
    }

    private static void OpenPublisher(ArticlePage source)
    {
        var articleWindow = Window.FromArticle(source);
        var publisher = new AndCondition(new PropertyCondition(AutomationElement.AutomationIdProperty, "js_name"),
            new PropertyCondition(AutomationElement.NameProperty, Account));
        var link = source.Document.FindFirst(TreeScope.Descendants, publisher);
        if (link == null || link.Current.ControlType != ControlType.Button) throw new InvalidOperationException("no-profile-link");
        if (link.Current.IsOffscreen && link.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var scroll))
        {
            ((ScrollItemPattern)scroll).ScrollIntoView();
            Thread.Sleep(300);
        }
        uint tick = CatalogSearch.InputTick();
        var before = BrowserTabs.Snapshot(articleWindow);
        if (ArticlePage.InWindow(articleWindow.Root, Account)?.Article != source.Article || CatalogSearch.InputTick() != tick)
            throw new InvalidOperationException("publisher-changed");
        articleWindow.Invoke(link);
        for (int attempt = 0; attempt < 20; attempt++)
        {
            Thread.Sleep(200);
            if (GetForegroundWindow() != new IntPtr(articleWindow.Root.Current.NativeWindowHandle)) continue;
            if (ProfileDocument(articleWindow.Root) == null) continue;
            ManagedTabs.Load()?.RememberNewProfile(articleWindow, before);
            return;
        }
        throw new InvalidOperationException("linked-profile-not-confirmed");
    }

    internal static ArticlePage RestoreArticle(ArticlePage source)
    {
        var root = Ancestor(source.Document, AutomationElement.RootElement, "Chrome_WidgetWin_0");
        if (!IsForeground(root) && source.Document.Current.IsKeyboardFocusable)
        {
            uint tick = CatalogSearch.InputTick();
            var active = ArticlePage.InWindow(root, Account);
            if (active?.Article != source.Article || !Automation.Compare(active.Document, source.Document) ||
                !root.Current.IsEnabled || root.Current.IsOffscreen || CatalogSearch.InputTick() != tick)
                throw new InvalidOperationException("recovery-target-changed");
            try { active.Document.SetFocus(); }
            catch (ElementNotEnabledException) { }
            catch (InvalidOperationException) { }
            Thread.Sleep(300);
            if (IsForeground(root))
            {
                var focused = ArticlePage.InWindow(root, Account);
                if (focused?.Article != source.Article) throw new InvalidOperationException("wrong-recovery-article");
                return focused;
            }
        }
        var window = Window.FromArticle(source);
        var previous = BrowserTabs.Snapshot(window);
        if (previous.Length != 1 || ManagedTabs.Load() == null) return source;
        OpenPublisher(source);
        var tabs = BrowserTabs.Snapshot(window);
        if (tabs.Length != 2 || ProfileDocument(window.Root) == null)
            throw new InvalidOperationException("unexpected-recovery-tabs");
        var original = tabs.Single(tab => !tab.Active);
        if (!previous[0].Key.StartsWith("single:") && original.Key != previous[0].Key)
            throw new InvalidOperationException("original-tab-changed");
        BrowserTabs.SelectKnown(window, original);
        for (int attempt = 0; attempt < 20; attempt++)
        {
            Thread.Sleep(120);
            window.EnsureActive();
            if (!BrowserTabs.Snapshot(window).Any(tab => tab.Active && tab.Key == original.Key)) continue;
            var page = ArticlePage.InWindow(window.Root, Account);
            if (page == null) continue;
            if (page.Article != source.Article) throw new InvalidOperationException("wrong-recovery-article");
            var managed = ManagedTabs.Load() ?? throw new InvalidOperationException("missing-tab-state");
            return managed.Finish(window, tabs, page, created: false, historical: true);
        }
        throw new InvalidOperationException("recovery-timeout");
    }

    public static Window CatalogWindow(AutomationElement document)
    {
        var root = AutomationElement.FromHandle(GetForegroundWindow());
        if (ProfileDocument(root) is not { } profile || !Automation.Compare(document, profile))
            throw new InvalidOperationException("profile-changed");
        return Window.FromBrowser(root);
    }

    public static string Open(string account, string? tesseract, DesktopProfile? profile)
    {
        if (account != Account || !Environment.UserInteractive) throw new InvalidOperationException("invalid-target");
        if (profile != null)
        {
            Window.ValidateProfile(profile);
            if (!profile.Standalone) throw new InvalidOperationException("standalone-profile-required");
        }
        if (UseStandalone(profile)) return "reused";
        if (FromOpenArticle(profile, tesseract ?? "")) return "reused";
        var existingHandles = Browsers(profile).Select(root => root.Current.NativeWindowHandle).ToHashSet();
        IntPtr main = CatalogSearch.FocusMain();
        bool detached = DetachProfile(main);
        bool searched = !detached;
        if (searched) new CatalogSearch(Account, tesseract ?? "").SelectAccount(main);
        uint tick = CatalogSearch.InputTick();
        for (int attempt = 0; attempt < 30; attempt++)
        {
            Thread.Sleep(250);
            try
            {
                if (UseStandalone(profile, loading: true))
                {
                    var root = AutomationElement.FromHandle(GetForegroundWindow());
                    if (searched && !existingHandles.Contains(root.Current.NativeWindowHandle) && CatalogSearch.InputTick() == tick)
                        ManagedTabs.Load()?.RememberNewProfile(Window.FromBrowser(root), []);
                    return detached ? "detached" : "opened";
                }
                if (!detached && GetForegroundWindow() == main) detached = DetachProfile(main);
            }
            catch (ElementNotAvailableException) { }
        }
        throw new InvalidOperationException("standalone-not-confirmed");
    }
}
