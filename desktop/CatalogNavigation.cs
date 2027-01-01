using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

internal static class CatalogNavigation
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);
    private delegate bool EnumChildProc(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumChildProc callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumChildProc callback, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
    [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int size);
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

    public static AutomationElement ArticlesTab(Window window)
    {
        window.EnsureAvailable();
        var root = window.Root;
        var document = ProfileDocument(root) ?? throw new InvalidOperationException("missing-profile");
        var tab = Visible(document, ControlType.TabItem, "文章").Single();
        if (!tab.Current.ClassName.Split(' ').Contains("active"))
        {
            if (!tab.Current.IsEnabled || ProfileDocument(root) is not { } current || !Automation.Compare(document, current))
                throw new InvalidOperationException("profile-changed");
            if (tab.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke)) ((InvokePattern)invoke).Invoke();
            else if (tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var select)) ((SelectionItemPattern)select).Select();
            else throw new InvalidOperationException("no-tab-action");
        }
        for (int attempt = 0; attempt < 20; attempt++)
        {
            window.EnsureAvailable();
            document = ProfileDocument(root);
            if (document != null && Visible(document, ControlType.TabItem, "文章").Single().Current.ClassName.Split(' ').Contains("active"))
                return document;
            Thread.Sleep(150);
        }
        throw new InvalidOperationException("article-tab-not-confirmed");
    }

    public static void OpenItem(Window window, AutomationElement document, AutomationElement button, uint tick)
    {
        window.EnsureAvailable();
        var info = button.Current;
        if (ProfileDocument(window.Root) is not { } current || !Automation.Compare(document, current) ||
            !info.IsEnabled || info.IsOffscreen || info.Name != button.Cached.Name ||
            info.ClassName != button.Cached.ClassName ||
            !button.TryGetCurrentPattern(InvokePattern.Pattern, out var action))
            throw new InvalidOperationException("article-not-in-view");
        if (CatalogSearch.InputTick() != tick) throw new InvalidOperationException("input-changed");
        ((InvokePattern)action).Invoke();
    }

    internal static Window ArticleWindow(ArticlePage page)
    {
        var root = Ancestor(page.Document, AutomationElement.RootElement, "Chrome_WidgetWin_0");
        var window = Window.FromBrowser(root);
        var current = ArticlePage.InWindow(window.Root, Account);
        if (current?.Article != page.Article || !Automation.Compare(current.Document, page.Document))
            throw new InvalidOperationException("article-changed");
        return window;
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

    private static IEnumerable<AutomationElement> BrowserRoots(DesktopProfile? profile, IntPtr parent)
    {
        // Filter native HWNDs before touching UIA, including during discovery.
        // Never ask the Qt chat window to build its accessibility tree.
        var hosts = new List<IntPtr>();
        bool Collect(IntPtr handle, IntPtr data)
        {
            var name = new StringBuilder(128);
            GetClassName(handle, name, name.Capacity);
            if (name.ToString() == "Chrome_WidgetWin_0" && Window.HasVisibleArea(handle)) hosts.Add(handle);
            return true;
        }
        if (parent == IntPtr.Zero)
        {
            if (!EnumWindows(Collect, IntPtr.Zero)) throw new InvalidOperationException("window-list-unavailable");
        }
        else EnumChildWindows(parent, Collect, IntPtr.Zero);
        int session = Process.GetCurrentProcess().SessionId;
        foreach (var handle in hosts)
        {
            if (GetWindowThreadProcessId(handle, out int pid) == 0) continue;
            using var owner = Process.GetProcessById(pid);
            if (owner.ProcessName != "WeChatAppEx" || owner.SessionId != session) continue;
            if (profile != null && !string.Equals(owner.MainModule?.FileName, profile.Executable, StringComparison.OrdinalIgnoreCase)) continue;
            CatalogSearch.RequireResponsive(handle);
            var root = AutomationElement.FromHandle(handle);
            if (root.Current.ProcessId != pid || new IntPtr(root.Current.NativeWindowHandle) != handle ||
                root.Current.ClassName != "Chrome_WidgetWin_0" || (parent != IntPtr.Zero && !IsChild(parent, handle)))
                throw new InvalidOperationException("browser-changed");
            yield return root;
        }
    }

    private static bool DetachProfile(IntPtr main, DesktopProfile? profile, uint tick)
    {
        CatalogSearch.RequireResponsive(main);
        if (CatalogSearch.InputTick() != tick || GetForegroundWindow() != main)
            throw new InvalidOperationException("input-changed");
        var profiles = BrowserRoots(profile, main)
            .Select(host => (host, document: ProfileDocument(host)))
            .Where(item => item.document != null).ToArray();
        if (profiles.Length == 0) return false;
        if (profiles.Length != 1) throw new InvalidOperationException("sidebar-not-verified");
        var (browser, document) = profiles[0];
        var buttons = Visible(browser, ControlType.Button, "恢复").Where(element => element.Current.ClassName == "ImageButton").ToArray();
        if (buttons.Length != 1) throw new InvalidOperationException("restore-button-not-unique");
        var button = buttons[0];
        var toolbar = Ancestor(button, browser, "ToolbarView");
        if (Visible(toolbar, ControlType.Button, "搜一搜").Length != 1 || !button.Current.IsEnabled ||
            !button.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke) ||
            ProfileDocument(browser) is not { } current || !Automation.Compare(document, current))
            throw new InvalidOperationException("sidebar-changed");
        var handle = new IntPtr(browser.Current.NativeWindowHandle);
        CatalogSearch.RequireResponsive(handle);
        CatalogSearch.RequireResponsive(main);
        if (!IsChild(main, handle)) throw new InvalidOperationException("sidebar-changed");
        CatalogSearch.CheckInput(main, tick);
        ((InvokePattern)invoke).Invoke();
        return true;
    }

    internal static IEnumerable<AutomationElement> Browsers(DesktopProfile? profile) => BrowserRoots(profile, IntPtr.Zero);

    internal static void RestoreIfMinimized(AutomationElement root)
    {
        var handle = new IntPtr(root.Current.NativeWindowHandle);
        if (!IsIconic(handle)) return;
        ShowWindowAsync(handle, 9);
        for (int attempt = 0; attempt < 10 && (IsIconic(handle) || root.Current.IsOffscreen); attempt++) Thread.Sleep(100);
        if (IsIconic(handle) || root.Current.IsOffscreen) throw new InvalidOperationException("browser-minimized");
    }

    // Called after an unchanged background refresh, or an explicit recovery.
    // Helpers run in separate processes, so enforce the cooldown under the navigation mutex.
    internal static bool TryFocusDocument(AutomationElement root, AutomationElement document, BrowserTabs.View view, uint tick)
    {
        var directory = Environment.GetEnvironmentVariable("WCC_RUNTIME_DIR");
        if (string.IsNullOrEmpty(directory) || !Path.IsPathFullyQualified(directory) ||
            IsForeground(root) || unchecked((uint)Environment.TickCount - tick) < 3_000 ||
            !document.Current.IsKeyboardFocusable || document.Current.IsOffscreen || !document.Current.IsEnabled ||
            !BrowserTabs.StillSelected(root, view) || CatalogSearch.InputTick() != tick) return false;
        var stamp = Path.Combine(directory, "document-focus.attempt");
        if (File.Exists(stamp) && DateTime.UtcNow - File.GetLastWriteTimeUtc(stamp) < TimeSpan.FromSeconds(30))
            return false;
        Directory.CreateDirectory(directory);
        File.WriteAllText(stamp, "");
        if (CatalogSearch.InputTick() != tick || IsForeground(root)) return false;
        try { document.SetFocus(); }
        catch (ElementNotEnabledException) { return false; }
        catch (InvalidOperationException) { return false; }
        Thread.Sleep(300);
        return true;
    }

    private static void RefreshProfile(Window window, bool confirmFresh)
    {
        var root = window.Root;
        if (!confirmFresh)
        {
            using var owner = Process.GetProcessById(root.Current.ProcessId);
            if (owner.StartTime.ToUniversalTime().AddHours(8).Date >= DateTime.UtcNow.AddHours(8).Date) return;
        }
        // An existing profile can be stale even within the same day. When
        // choosing a live target, require a fresh document from this tab.
        var view = BrowserTabs.ActiveView(root) ?? throw new InvalidOperationException("profile-view-unknown");
        var document = ProfileDocument(root) ?? throw new InvalidOperationException("existing-profile-not-ready");
        var initial = document.GetRuntimeId();
        var tab = Visible(document, ControlType.TabItem, "文章").Single().GetRuntimeId();
        var tick = CatalogSearch.InputTick();
        if (!BrowserTabs.PostRefresh(root, view)) throw new InvalidOperationException("profile-refresh-denied");
        var elapsed = Stopwatch.StartNew();
        bool retried = false;
        while (elapsed.ElapsedMilliseconds < 6500)
        {
            Thread.Sleep(200);
            try
            {
                window.EnsureAvailable();
                var current = ProfileDocument(root);
                if (current == null) continue;
                if (!BrowserTabs.StillSelected(root, view)) throw new InvalidOperationException("profile-changed");
                if (!current.GetRuntimeId().SequenceEqual(initial) ||
                    !Visible(current, ControlType.TabItem, "文章").Single().GetRuntimeId().SequenceEqual(tab)) return;
                if (retried || elapsed.ElapsedMilliseconds < 3100) continue;
                retried = true;
                if (CatalogSearch.InputTick() != tick) continue;
                bool focused = TryFocusDocument(root, current, view, tick);
                uint retryTick = focused ? CatalogSearch.InputTick() : tick;
                if (ProfileDocument(root) is not { } same || !Automation.Compare(same, current) ||
                    CatalogSearch.InputTick() != retryTick) continue;
                if (!BrowserTabs.PostRefresh(root, view)) throw new InvalidOperationException("profile-refresh-denied");
            }
            catch (ElementNotAvailableException) { }
        }
        throw new InvalidOperationException("profile-refresh-unconfirmed");
    }

    private static Window? UseStandalone(DesktopProfile? profile, bool loading = false, bool confirmFresh = false)
    {
        bool sawUnreadyProfile = false;
        foreach (var root in Browsers(profile))
        {
            var target = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
                new PropertyCondition(AutomationElement.NameProperty, Account));
            if (root.FindFirst(TreeScope.Descendants, target) == null) continue;
            RestoreIfMinimized(root);
            var info = root.Current;
            if (info.IsOffscreen || !info.IsEnabled || ProfileDocument(root) == null)
            {
                sawUnreadyProfile = true;
                continue;
            }
            var window = Window.FromBrowser(root);
            if (ProfileDocument(window.Root) == null) throw new InvalidOperationException("profile-changed");
            if (!loading) RefreshProfile(window, confirmFresh);
            return window;
        }
        if (sawUnreadyProfile && !loading) throw new InvalidOperationException("existing-profile-not-ready");
        return null;
    }

    private static Window? FromOpenArticle(DesktopProfile? profile, string tesseract, bool confirmFresh)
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
            var window = Window.FromBrowser(root);
            var selected = BrowserTabs.Select(window, Account, tesseract);
            if (selected == null) continue;
            for (int attempt = 0; attempt < 20; attempt++)
            {
                Thread.Sleep(150);
                window.EnsureAvailable();
                if (ProfileDocument(window.Root) != null && BrowserTabs.Snapshot(window).Any(tab => tab.Active && tab.Key == selected))
                {
                    RefreshProfile(window, confirmFresh);
                    return window;
                }
            }
            throw new InvalidOperationException("profile-tab-not-confirmed");
        }
        if (source == null) return null;
        var browser = ArticleWindow(source);
        OpenPublisher(browser, source);
        return browser;
    }

    private static void OpenPublisher(Window articleWindow, ArticlePage source)
    {
        articleWindow.EnsureAvailable();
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
        var current = ArticlePage.InWindow(articleWindow.Root, Account);
        if (current?.Article != source.Article || !Automation.Compare(current.Document, source.Document) ||
            !link.Current.IsEnabled || link.Current.IsOffscreen || link.Current.Name != Account ||
            !link.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke) || CatalogSearch.InputTick() != tick)
            throw new InvalidOperationException("publisher-changed");
        ((InvokePattern)invoke).Invoke();
        for (int attempt = 0; attempt < 20; attempt++)
        {
            Thread.Sleep(200);
            articleWindow.EnsureAvailable();
            if (ProfileDocument(articleWindow.Root) == null) continue;
            if (CatalogSearch.InputTick() == tick) ManagedTabs.Load()?.RememberNewProfile(articleWindow, before);
            return;
        }
        throw new InvalidOperationException("linked-profile-not-confirmed");
    }

    internal static ArticlePage RestoreArticle(ArticlePage source)
    {
        // Called only on a throttled recovery request. Keep ordinary polls in the
        // background and never take focus from an active user.
        uint tick = CatalogSearch.InputTick();
        if (unchecked((uint)Environment.TickCount - tick) < 10_000) return source;
        var window = ArticleWindow(source);
        var root = window.Root;
        if (!IsForeground(root))
        {
            var view = BrowserTabs.ActiveView(root);
            if (view == null || !TryFocusDocument(root, source.Document, view, tick)) return source;
            var focused = ArticlePage.InWindow(root, Account);
            if (focused?.Article != source.Article || !BrowserTabs.StillSelected(root, view))
                throw new InvalidOperationException("wrong-recovery-article");
            return focused;
        }
        var previous = BrowserTabs.Snapshot(window);
        if (previous.Length != 1 || ManagedTabs.Load() == null || CatalogSearch.InputTick() != tick) return source;
        OpenPublisher(window, source);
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
            window.EnsureAvailable();
            if (!BrowserTabs.Snapshot(window).Any(tab => tab.Active && tab.Key == original.Key)) continue;
            var page = ArticlePage.InWindow(window.Root, Account);
            if (page == null) continue;
            if (page.Article != source.Article) throw new InvalidOperationException("wrong-recovery-article");
            var managed = ManagedTabs.Load() ?? throw new InvalidOperationException("missing-tab-state");
            return managed.Finish(window, tabs, page, created: false, historical: true);
        }
        throw new InvalidOperationException("recovery-timeout");
    }

    public static (Window Browser, string Path) Open(string account, string? tesseract, DesktopProfile? profile, bool confirmFresh = false)
    {
        if (account != Account || !Environment.UserInteractive) throw new InvalidOperationException("invalid-target");
        if (profile != null)
        {
            Window.ValidateProfile(profile);
            if (!profile.Standalone) throw new InvalidOperationException("standalone-profile-required");
        }
        uint tick = CatalogSearch.InputTick();
        var existing = UseStandalone(profile, confirmFresh: confirmFresh) ?? FromOpenArticle(profile, tesseract ?? "", confirmFresh);
        if (existing != null) return (existing, "reused");
        var existingHandles = Browsers(profile).Select(root => root.Current.NativeWindowHandle).ToHashSet();
        IntPtr main = CatalogSearch.FocusMain(tick);
        bool detached = DetachProfile(main, profile, tick);
        bool searched = !detached;
        if (searched) tick = new CatalogSearch(Account, tesseract ?? "").SelectAccount(main, tick);
        var waiting = Stopwatch.StartNew();
        long nextSidebarCheck = 0;
        while (waiting.ElapsedMilliseconds < 7500)
        {
            Thread.Sleep(250);
            try
            {
                if (UseStandalone(profile, loading: true) is { } opened)
                {
                    // Observing a verified standalone profile needs no mouse
                    // ownership. Never claim a tab after intervening input.
                    if (searched && CatalogSearch.InputTick() == tick &&
                        !existingHandles.Contains(opened.Root.Current.NativeWindowHandle))
                        ManagedTabs.Load()?.RememberNewProfile(opened, []);
                    if (confirmFresh && detached) RefreshProfile(opened, confirmFresh: true);
                    return (opened, detached ? "detached" : "opened");
                }
                if (!detached && GetForegroundWindow() == main && CatalogSearch.InputTick() == tick &&
                    waiting.ElapsedMilliseconds >= nextSidebarCheck)
                {
                    nextSidebarCheck = waiting.ElapsedMilliseconds + 750;
                    detached = DetachProfile(main, profile, tick);
                }
            }
            catch (ElementNotAvailableException) { }
            // A newly detached window may expose the document before its tab strip.
            catch (InvalidOperationException error) when (error.Message == "ambiguous-tab-strip") { }
        }
        throw new InvalidOperationException("standalone-not-confirmed");
    }
}
