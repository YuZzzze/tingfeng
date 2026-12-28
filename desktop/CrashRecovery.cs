using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Windows.Automation;

internal static class CrashRecovery
{
    private sealed record Checkpoint(Article Article, BrowserTabs.View View);

    private static string? CheckpointPath()
    {
        var directory = Environment.GetEnvironmentVariable("WCC_RUNTIME_DIR");
        return !string.IsNullOrEmpty(directory) && Path.IsPathFullyQualified(directory)
            ? Path.Combine(directory, "article-view.json") : null;
    }

    public static void Remember(AutomationElement root, Article article, BrowserTabs.View view)
    {
        var file = CheckpointPath();
        if (file == null) return;
        var record = JsonSerializer.Serialize(new Checkpoint(article, view));
        if (File.Exists(file) && File.ReadAllText(file) == record) return;
        if (ArticlePage.InWindow(root, article.Account)?.Article != article || BrowserTabs.ActiveView(root) != view)
            throw new InvalidOperationException("article-changed");
        File.WriteAllText(file + ".tmp", record);
        File.Move(file + ".tmp", file, true);
    }

    private static Checkpoint? ReadCheckpoint(string file) => JsonSerializer.Deserialize<Checkpoint>(File.ReadAllText(file));

    internal static string? VerifiedTab(Article target)
    {
        var file = CheckpointPath();
        if (file == null || !File.Exists(file)) return null;
        var saved = ReadCheckpoint(file);
        return saved?.Article == target ? saved.View.TabKey : null;
    }

    private static bool Matches(BrowserTabs.View view, Article target)
    {
        var file = CheckpointPath();
        if (file == null) return false;
        if (!File.Exists(file))
            return view.TabKey != null && ManagedTabs.Load()?.Owns(view.TabKey, target) == true;
        var saved = ReadCheckpoint(file);
        if (saved?.Article != target) return false;
        if (view.TabKey != null && saved.View.TabKey != null) return view.TabKey == saved.View.TabKey;
        return view.Single && saved.View.Single && view.ContentKey == saved.View.ContentKey;
    }

    private static AutomationElement? ReloadButton(AutomationElement root)
    {
        var crash = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ClassNameProperty, "SadTabView"))
            .Cast<AutomationElement>().SingleOrDefault(view => !view.Current.IsOffscreen);
        if (crash == null || TreeWalker.RawViewWalker.GetParent(crash)?.Current.ClassName != "ContentsWebView") return null;
        var message = crash.FindFirst(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
            new PropertyCondition(AutomationElement.NameProperty, "喔唷，崩溃啦！")));
        if (message == null || message.Current.IsOffscreen) return null;
        return crash.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ClassNameProperty, "MdTextButton"),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.NameProperty, "重新加载"))).Cast<AutomationElement>()
            .SingleOrDefault(button => button.Current.IsEnabled && !button.Current.IsOffscreen);
    }

    public static object? Check(DesktopProfile profile, Article target, bool reload)
    {
        var match = CatalogNavigation.Browsers(profile)
            .Where(root => !root.Current.IsOffscreen && root.Current.IsEnabled && ReloadButton(root) != null)
            .Select(root => new { Root = root, View = BrowserTabs.ActiveView(root) })
            .SingleOrDefault(item => item.View != null && Matches(item.View, target));
        if (match == null) return null;
        if (reload)
        {
            var button = ReloadButton(match.Root);
            if (button == null || !button.TryGetCurrentPattern(InvokePattern.Pattern, out var action) ||
                BrowserTabs.ActiveView(match.Root) != match.View || button.Current.IsOffscreen || !button.Current.IsEnabled)
                return null;
            ((InvokePattern)action).Invoke();
        }
        return new { status = "crashed", article = target };
    }
}
