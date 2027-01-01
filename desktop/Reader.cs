using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Windows.Automation;

internal record Article(string Account, string Id, long PublishedAt);
internal record Comment(string OccurrenceId, bool Author, string Body, string TimeText);
internal record Request(DesktopProfile? Profile, string Operation, string Account, Article? Target,
                        bool AllowOpen, string? OccurrenceId, string? Tesseract, DateOnly? SampleDay, bool Recover = false);

internal sealed class Reader(Window window)
{
    private static long PublishedAt(AutomationElement time)
    {
        string[] formats = ["yyyy-MM-dd HH:mm", "yyyy-MM-dd HH:mm:ss", "yyyy年M月d日 HH:mm", "yyyy/M/d HH:mm"];
        var date = DateTime.ParseExact(Window.Text(time), formats, CultureInfo.InvariantCulture, DateTimeStyles.AllowWhiteSpaces);
        return new DateTimeOffset(date, TimeSpan.FromHours(8)).ToUnixTimeMilliseconds();
    }

    private AutomationElement WaitFor(string role)
    {
        for (int attempt = 0; attempt < 20; attempt++)
        {
            window.EnsureActive();
            var control = window.Find(window.Root, role);
            if (control != null && !control.Current.IsOffscreen) return control;
            Thread.Sleep(150);
        }
        throw new InvalidOperationException();
    }

    private static int Count(AutomationElement control) =>
        int.Parse(Window.Text(control), NumberStyles.None, CultureInfo.InvariantCulture);

    private Dictionary<Article, AutomationElement> Catalog(string account, bool navigate)
    {
        var catalog = window.Find(window.Root, "catalog");
        if (navigate && (catalog == null || catalog.Current.IsOffscreen))
        {
            var open = window.Require(window.Root, "openCatalog");
            if (Window.Text(open) != account) throw new InvalidOperationException();
            window.Invoke(open);
            catalog = WaitFor("catalog");
        }
        if (catalog == null || catalog.Current.IsOffscreen ||
            Window.Text(window.Require(catalog, "catalogAccount")) != account ||
            window.Find(catalog, "catalogReady") is not { Current.IsOffscreen: false })
            throw new InvalidOperationException("list-loading");
        int expected = Count(window.Require(catalog, "catalogCount"));
        var result = new Dictionary<Article, AutomationElement>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in window.Rows(catalog, "articlePrefix"))
        {
            var article = new Article(account, Window.Text(window.Require(item, "itemId")),
                PublishedAt(window.Require(item, "itemTime")));
            if (!ids.Add(article.Id) || article.PublishedAt <= 0 || article.PublishedAt > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
                throw new InvalidOperationException("list-format-unconfirmed");
            result.Add(article, item);
        }
        if (window.Find(window.Root, "catalog") is not { } current || !Automation.Compare(catalog, current) ||
            current.Current.IsOffscreen || window.Find(current, "catalogReady") is not { Current.IsOffscreen: false } ||
            Count(window.Require(current, "catalogCount")) != expected) throw new InvalidOperationException("list-changing");
        if (result.Count != expected) throw new InvalidOperationException("list-incomplete");
        if (result.Count == 0) throw new InvalidOperationException("no-candidates");
        return result;
    }

    private Article CurrentArticle()
    {
        window.EnsureActive();
        if (window.Standalone)
        {
            var page = ArticlePage.InWindow(window.Root, CatalogNavigation.Account);
            window.EnsureActive();
            return page?.Article ?? throw new InvalidOperationException("unverified-article");
        }
        var detail = window.Require(window.Root, "article");
        if (detail.Current.IsOffscreen) throw new InvalidOperationException();
        return new Article(Window.Text(window.Require(detail, "account")),
            Window.Text(window.Require(detail, "articleId")), PublishedAt(window.Require(detail, "publishedAt")));
    }

    private Comment ReadComment(AutomationElement row)
    {
        var occurrence = row.Current.AutomationId;
        var badge = window.Find(row, "authorBadge");
        if (badge != null && Window.Text(badge) != "作者") throw new InvalidOperationException();
        var body = window.Require(row, "body");
        var time = window.Require(row, "time");
        return new Comment(occurrence, badge != null, badge == null ? string.Empty : Window.Text(body), Window.Text(time));
    }

    private IEnumerable<AutomationElement> Pages(AutomationElement panel)
    {
        window.EnsureActive();
        if (!panel.TryGetCurrentPattern(ScrollPattern.Pattern, out var pattern) || !((ScrollPattern)pattern).Current.VerticallyScrollable)
        {
            yield return panel;
            yield break;
        }
        var scroll = (ScrollPattern)pattern;
        if (scroll.Current.VerticalScrollPercent > 0)
        {
            scroll.SetScrollPercent(ScrollPattern.NoScroll, 0);
            Thread.Sleep(180);
        }
        for (int page = 0; page < 60; page++)
        {
            window.EnsureActive();
            double position = scroll.Current.VerticalScrollPercent;
            yield return panel;
            if (position >= 99.99 || position == ScrollPattern.NoScroll) yield break;
            window.EnsureActive();
            double step = Math.Max(1, scroll.Current.VerticalViewSize * 0.75);
            scroll.SetScrollPercent(ScrollPattern.NoScroll, Math.Min(100, position + step));
            Thread.Sleep(150);
            if (scroll.Current.VerticalScrollPercent <= position) throw new InvalidOperationException();
        }
        throw new InvalidOperationException();
    }

    private object Comments(Article target, AutomationElement panel)
    {
        int count = Count(window.Require(panel, "commentCount"));
        if (count == 0)
        {
            // Zero from the counter can be a loading placeholder. The mapped
            // empty control must also be visible in the same verified panel.
            bool LooksEmpty() => !panel.Current.IsOffscreen &&
                window.Find(panel, "empty") is { Current.IsOffscreen: false } &&
                !window.Rows(panel, "commentPrefix").Any();
            if (!LooksEmpty()) return new { status = "unreadable" };
            Thread.Sleep(180);
            if (CurrentArticle() != target ||
                window.Find(window.Root, "comments") is not { } current || !Automation.Compare(panel, current) ||
                Count(window.Require(panel, "commentCount")) != 0 || !LooksEmpty())
                return new { status = "unreadable" };
            return new { status = "complete", article = target, rows = Array.Empty<Comment>(), emptyConfirmed = true };
        }
        var seen = new Dictionary<string, Comment>();
        foreach (var page in Pages(panel))
        {
            var current = new HashSet<string>();
            foreach (var row in window.Rows(page, "commentPrefix"))
            {
                var comment = ReadComment(row);
                if (!current.Add(comment.OccurrenceId)) throw new InvalidOperationException();
                if (seen.TryGetValue(comment.OccurrenceId, out var prior) &&
                    (prior.Author != comment.Author || prior.Body != comment.Body)) throw new InvalidOperationException();
                seen[comment.OccurrenceId] = comment;
            }
            if (seen.Count == count) break;
        }
        if (count != seen.Count || count != Count(window.Require(panel, "commentCount")) ||
            CurrentArticle() != target || window.Find(window.Root, "comments") is not { } final || !Automation.Compare(panel, final))
            throw new InvalidOperationException();
        return new { status = "complete", article = target, rows = seen.Values, emptyConfirmed = false };
    }

    private object Capture(Article target, AutomationElement panel, string occurrence)
    {
        if (!occurrence.StartsWith(window.Id("commentPrefix"), StringComparison.Ordinal)) throw new InvalidOperationException();
        foreach (var page in Pages(panel))
        {
            var row = window.Rows(page, "commentPrefix").SingleOrDefault(item => item.Current.AutomationId == occurrence);
            if (row == null) continue;
            if (row.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var pattern))
            {
                window.EnsureActive();
                ((ScrollItemPattern)pattern).ScrollIntoView();
                Thread.Sleep(150);
            }
            if (row.Current.IsOffscreen || !Window.VisibleBounds(panel).Contains(Window.VisibleBounds(row))) continue;
            var before = ReadComment(row);
            if (!before.Author || before.OccurrenceId != occurrence || CurrentArticle() != target)
                throw new InvalidOperationException();
            var image = Screenshot.Take(window, panel, row);
            if (before != ReadComment(row) || CurrentArticle() != target) throw new InvalidOperationException();
            return new { status = "captured", article = target, occurrenceId = occurrence,
                originalPng = image.Original, bodyPng = image.Body, body = before.Body };
        }
        throw new InvalidOperationException();
    }

    public object Execute(Request request)
    {
        if (window.Find(window.Root, "login") is { Current.IsOffscreen: false }) return new { status = "login-required" };
        if (request.Operation is "list" or "candidate")
            return new { complete = true, articles = Catalog(request.Account, request.Operation == "list").Keys };
        var target = request.Target ?? throw new InvalidOperationException();
        if (target.Account != request.Account) throw new InvalidOperationException();
        if (request.Operation == "read" && request.AllowOpen && !window.Standalone)
        {
            var catalog = Catalog(target.Account, false);
            long latest = catalog.Keys.Max(article => article.PublishedAt);
            if (catalog.Keys.Count(article => article.PublishedAt == latest) != 1)
                throw new InvalidOperationException("multiple-candidates");
            if (target.PublishedAt != latest || !catalog.TryGetValue(target, out var item))
                throw new InvalidOperationException("list-changing");
            window.Invoke(item);
            WaitFor("article");
        }
        if (window.Find(window.Root, "crash") is { Current.IsOffscreen: false })
        {
            var tab = window.Require(window.Root, "activeTab");
            if (tab.Current.IsOffscreen || Window.Text(window.Require(tab, "tabArticleId")) != target.Id)
                throw new InvalidOperationException();
            if (request.Operation == "refresh") window.Invoke(window.Require(tab, "reload"));
            return new { status = "crashed", article = target };
        }
        if (request.Operation == "refresh") throw new InvalidOperationException();
        var actual = CurrentArticle();
        if (actual != target) return new { status = "wrong-article" };
        var panel = window.Find(window.Root, "comments");
        if (request.AllowOpen && (panel == null || panel.Current.IsOffscreen))
        {
            window.Invoke(window.Require(window.Require(window.Root, "article"), "openComments"));
            panel = WaitFor("comments");
        }
        if (panel == null || panel.Current.IsOffscreen) throw new InvalidOperationException();
        if (request.Operation == "read") return Comments(actual, panel);
        if (request.Operation == "capture" && request.OccurrenceId != null) return Capture(actual, panel, request.OccurrenceId);
        throw new InvalidOperationException();
    }
}
