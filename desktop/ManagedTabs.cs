using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Windows.Automation;

internal sealed class ManagedTabs
{
    private readonly string file;
    private readonly Dictionary<string, Article?> owned;

    private ManagedTabs(string directory)
    {
        file = Path.Combine(directory, "managed-tabs.json");
        owned = File.Exists(file) ? JsonSerializer.Deserialize<Dictionary<string, Article?>>(File.ReadAllText(file))
            ?? throw new InvalidOperationException("invalid-tab-record") : new();
    }

    public static ManagedTabs? Load()
    {
        var directory = Environment.GetEnvironmentVariable("WCC_RUNTIME_DIR");
        return !string.IsNullOrEmpty(directory) && Path.IsPathFullyQualified(directory) ? new ManagedTabs(directory) : null;
    }

    internal bool Owns(string key, Article article) => owned.TryGetValue(key, out var saved) && saved == article;

    private void Save()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        string temporary = file + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(owned));
        File.Move(temporary, file, true);
    }

    private void Remember(Window window, string key, Article? article)
    {
        if (BrowserTabs.Snapshot(window).Single(tab => tab.Active).Key != key || !Matches(window, article))
            throw new InvalidOperationException("new-tab-not-confirmed");
        owned[key] = article;
        Save();
    }

    public void RememberNewProfile(Window window, BrowserTabs.Tab[] before)
    {
        var after = BrowserTabs.Snapshot(window);
        var current = after.Single(tab => tab.Active);
        if (after.Length == before.Length + 1 && (before.All(prior => after.Any(tab => tab.Key == prior.Key)) ||
            (before.Length == 1 && before[0].Key.StartsWith("single:"))) &&
            !before.Any(tab => tab.Key == current.Key)) Remember(window, current.Key, null);
    }

    private static bool Matches(Window window, Article? article) => article == null
        ? CatalogNavigation.ProfileDocument(window.Root) != null
        : ArticlePage.InWindow(window.Root, article.Account)?.Article == article;

    private static ArticlePage VerifySelected(Window window, string key, Article article)
    {
        for (int attempt = 0; attempt < 12; attempt++)
        {
            window.EnsureAvailable();
            if (BrowserTabs.Snapshot(window).Single(tab => tab.Active).Key == key)
            {
                var page = ArticlePage.InWindow(window.Root, article.Account);
                if (page?.Article == article) return page;
            }
            Thread.Sleep(120);
        }
        throw new InvalidOperationException("tab-identity-mismatch");
    }

    internal ArticlePage? ResumeFromProfile(DesktopProfile profile, Article target)
    {
        uint tick = CatalogSearch.InputTick();
        if (unchecked((uint)Environment.TickCount - tick) < 10_000) return null;
        // A user-opened tab can be resumed by its exact last verified key. This
        // does not add it to owned, which alone grants permission to close it.
        var verified = CrashRecovery.VerifiedTab(target);
        var match = CatalogNavigation.Browsers(profile)
            .Where(root => !root.Current.IsOffscreen && root.Current.IsEnabled && CatalogNavigation.ProfileDocument(root) != null)
            .Select(Window.FromBrowser)
            .SelectMany(window => BrowserTabs.Snapshot(window)
                .Where(tab => !tab.Active && (verified != null ? tab.Key == verified : Owns(tab.Key, target)))
                .Select(tab => new { Window = window, Tab = tab }))
            .SingleOrDefault();
        if (match == null || CatalogNavigation.ProfileDocument(match.Window.Root) == null || CatalogSearch.InputTick() != tick)
            return null;
        BrowserTabs.SelectKnown(match.Window, match.Tab);
        return VerifySelected(match.Window, match.Tab.Key, target);
    }

    private static void CloseOld(Window window, BrowserTabs.Tab old, Article? previous, string current)
    {
        window.EnsureActive();
        BrowserTabs.SelectKnown(window, old);
        uint tick = CatalogSearch.InputTick();
        for (int attempt = 0; attempt < 15; attempt++)
        {
            Thread.Sleep(120);
            if (BrowserTabs.Snapshot(window).Any(tab => tab.Active && tab.Key == old.Key) && Matches(window, previous)) break;
        }
        var tabs = BrowserTabs.Snapshot(window);
        var selected = tabs.Single(tab => tab.Active);
        if (selected.Key != old.Key || old.Key == current || !tabs.Any(tab => tab.Key == current))
            throw new InvalidOperationException("protected-tab-missing");
        var close = selected.Element.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.ClassNameProperty, "ImageButton"),
            new PropertyCondition(AutomationElement.NameProperty, "关闭"))).Cast<AutomationElement>().Single();
        window.EnsureClear(Window.VisibleBounds(close));
        if (!Matches(window, previous) || CatalogSearch.InputTick() != tick)
            throw new InvalidOperationException("old-tab-changed");
        window.Invoke(close);
        for (int attempt = 0; attempt < 15; attempt++)
        {
            Thread.Sleep(100);
            var remaining = BrowserTabs.Snapshot(window);
            if (remaining.Any(tab => tab.Key == old.Key)) continue;
            if (remaining.Length == tabs.Length - 1 && remaining.All(tab => tabs.Any(prior => prior.Key == tab.Key))) return;
            throw new InvalidOperationException("tab-strip-changed");
        }
        throw new InvalidOperationException("close-unconfirmed");
    }

    public ArticlePage Finish(Window window, BrowserTabs.Tab[] before, ArticlePage page, bool created, bool historical)
    {
        var tabs = BrowserTabs.Snapshot(window);
        string home = before.Single(tab => tab.Active).Key;
        string current = tabs.Single(tab => tab.Active).Key;
        bool firstSplit = created && before.Length == 1 && home.StartsWith("single:") && tabs.Length == 2;
        if (home == current || (!firstSplit && !before.All(item => tabs.Any(tab => tab.Key == item.Key))) ||
            ArticlePage.InWindow(window.Root, page.Article.Account)?.Article != page.Article)
            throw new InvalidOperationException("unexpected-article-window");
        if (created && tabs.Length == before.Length + 1 && !before.Any(tab => tab.Key == current))
            Remember(window, current, page.Article);
        // Closing a tab still requires a clear foreground surface. Keep it until safe.
        if (!CatalogNavigation.IsForeground(window.Root)) return page;
        foreach (var key in tabs.Select(tab => tab.Key).Where(key => key != current && owned.ContainsKey(key)).OrderBy(key => key == home))
        {
            var previous = owned[key];
            if (previous != null && (historical || previous.Account != page.Article.Account ||
                previous.Id == page.Article.Id || previous.PublishedAt >= page.Article.PublishedAt)) continue;
            var old = BrowserTabs.Snapshot(window).Single(tab => tab.Key == key);
            try
            {
                CloseOld(window, old, previous, current);
                owned.Remove(old.Key);
                Save();
            }
            finally
            {
                var target = BrowserTabs.Snapshot(window).Single(tab => tab.Key == current);
                BrowserTabs.SelectKnown(window, target);
                page = VerifySelected(window, current, page.Article);
            }
        }
        return page;
    }
}
