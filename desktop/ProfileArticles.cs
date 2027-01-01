using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

internal static class ProfileArticles
{
    internal record Publication(DateOnly Day, TimeOnly? Time = null);
    internal record Card(Publication Published, string Title);
    internal record ListNode(ControlType Type, string Name, string ClassName, bool Offscreen);
    internal record Catalog((int Index, Card Card)[] Items, bool ReachedEnd);

    private static Publication Published(string label, DateTimeOffset now)
    {
        var today = DateOnly.FromDateTime(now.DateTime);
        if (label == "昨天") return new Publication(today.AddDays(-1));
        if (label is "今天" or "刚刚") return new Publication(today);
        var clock = Regex.Match(label, @"\A(?:(今天|昨天|\d{4}年\d{1,2}月\d{1,2}日)\s+)?((?:[01]?\d|2[0-3]):[0-5]\d)\z");
        if (clock.Success && TimeOnly.TryParseExact(clock.Groups[2].Value, ["H:mm", "HH:mm"],
            CultureInfo.InvariantCulture, DateTimeStyles.None, out var time))
        {
            var day = clock.Groups[1].Success ? Published(clock.Groups[1].Value, now).Day : today;
            if (day.ToDateTime(time) > now.DateTime) throw new InvalidOperationException("list-format-unconfirmed");
            return new Publication(day, time);
        }
        var recent = Regex.Match(label, @"^(\d+)(分钟|小时)前$");
        if (recent.Success)
        {
            int size = recent.Groups[2].Value == "分钟" ? 1 : 60;
            if (!int.TryParse(recent.Groups[1].Value, CultureInfo.InvariantCulture, out int units) || units >= 1440 / size)
                throw new InvalidOperationException("list-format-unconfirmed");
            var latest = DateOnly.FromDateTime(now.AddMinutes(-units * size).DateTime);
            var earliest = DateOnly.FromDateTime(now.AddMinutes(-(units + 1) * size).DateTime);
            if (earliest != latest) throw new InvalidOperationException("list-format-unconfirmed");
            return new Publication(latest);
        }
        if (label.Length == 3 && label.StartsWith("星期"))
        {
            int weekday = "日一二三四五六".IndexOf(label[2]);
            if (weekday < 0) throw new InvalidOperationException("list-format-unconfirmed");
            int distance = ((int)today.DayOfWeek - weekday + 7) % 7;
            if (distance == 0) throw new InvalidOperationException("list-format-unconfirmed");
            return new Publication(today.AddDays(-distance));
        }
        if (DateOnly.TryParseExact(label, "yyyy年M月d日", CultureInfo.InvariantCulture, DateTimeStyles.None, out var full)) return new Publication(full);
        for (int year = today.Year; year >= today.Year - 1; year--)
        {
            if (DateOnly.TryParseExact($"{year}年{label}", "yyyy年M月d日", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)
                && day <= today) return new Publication(day);
        }
        throw new InvalidOperationException("list-format-unconfirmed");
    }

    internal static Catalog ReadList(ListNode[] nodes, DateTimeOffset now)
    {
        var items = new List<(int Index, Card Card)>();
        Publication? published = null;
        bool inList = false;
        bool reachedEnd = false;
        bool awaitingCard = false;
        for (int index = 0; index < nodes.Length; index++)
        {
            var node = nodes[index];
            if (node.Type == ControlType.TabItem && node.Name == "文章" && node.ClassName.Split(' ').Contains("active"))
            {
                if (inList) throw new InvalidOperationException("list-format-unconfirmed");
                inList = true;
            }
            if (!inList || node.Type == ControlType.TabItem) continue;
            if (node.ClassName.StartsWith("os-scrollbar", StringComparison.Ordinal)) break;
            if (node.Type == ControlType.Text)
            {
                string label = node.Name.Trim();
                if (label is "没有更多" or "已无更多")
                {
                    reachedEnd = !node.Offscreen;
                    break;
                }
                if (label is "加载失败" or "加载失败，点击重试" or "网络异常，请重试" or "点击重试")
                    throw new InvalidOperationException("list-load-failed");
                if (label is "正在加载..." or "正在加载…")
                {
                    if (node.Offscreen) break;
                    throw new InvalidOperationException("list-loading");
                }
                if (awaitingCard) throw new InvalidOperationException("list-incomplete");
                published = Published(label, now);
                awaitingCard = true;
                continue;
            }
            if (node.Type != ControlType.Button || !node.ClassName.Split(' ').Contains("article-item") || published == null)
                throw new InvalidOperationException("list-format-unconfirmed");
            string title = Regex.Replace(node.Name.Trim(), @"\s+阅读\s*\d[\d.,]*(?:万\+?|\+)?\z", "").Trim();
            if (title.Length == 0 || published.Day > DateOnly.FromDateTime(now.DateTime))
                throw new InvalidOperationException("list-format-unconfirmed");
            items.Add((index, new Card(published, title)));
            awaitingCard = false;
        }
        if (awaitingCard || items.Count == 0 && !reachedEnd) throw new InvalidOperationException("list-incomplete");
        if (items.Count != 0 && nodes[items[0].Index].Offscreen) throw new InvalidOperationException("list-not-at-top");
        return new Catalog(items.ToArray(), reachedEnd);
    }

    internal static (int Index, Card Card) Choose(Catalog list, DateOnly? sample)
    {
        var items = list.Items;
        if (items.Length == 0) throw new InvalidOperationException("no-candidates");
        var day = sample ?? items.Max(entry => entry.Card.Published.Day);
        if (!list.ReachedEnd)
        {
            // The feed groups ordinary cards by date. A date reversal can be a
            // pinned row and invalidates the older-group boundary.
            if (items.Zip(items.Skip(1)).Any(pair => pair.First.Card.Published.Day < pair.Second.Card.Published.Day))
                throw new InvalidOperationException("list-order-unconfirmed");
            if (items[^1].Card.Published.Day >= day) throw new InvalidOperationException("list-incomplete");
        }
        var matches = items.Where(entry => entry.Card.Published.Day == day).ToArray();
        if (matches.Length == 0) throw new InvalidOperationException("no-candidates");
        if (matches.Length == 1) return matches[0];
        if (matches.Any(entry => !entry.Card.Published.Time.HasValue))
            throw new InvalidOperationException("multiple-candidates");
        var sorted = matches.OrderByDescending(entry => entry.Card.Published.Time).ToArray();
        if (sorted[0].Card.Published.Time == sorted[1].Card.Published.Time)
            throw new InvalidOperationException("multiple-candidates");
        return sorted[0];
    }

    private static (Catalog List, AutomationElement[] Elements) Read(AutomationElement document)
    {
        var cache = new CacheRequest();
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ClassNameProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        using var active = cache.Activate();
        var elements = document.FindAll(TreeScope.Descendants, Condition.TrueCondition).Cast<AutomationElement>().ToArray();
        var rows = elements.Select(element =>
        {
            var info = element.Cached;
            return new ListNode(info.ControlType, info.Name, info.ClassName, info.IsOffscreen);
        }).ToArray();
        return (ReadList(rows, DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8))), elements);
    }

    private static bool SameList(Catalog first, Catalog second) =>
        first.ReachedEnd == second.ReachedEnd &&
        first.Items.Select(item => item.Card).SequenceEqual(second.Items.Select(item => item.Card));

    private static (AutomationElement Document, Catalog List) Candidate(Window window, DateOnly? sample)
    {
        var document = CatalogNavigation.ArticlesTab(window);
        Program.SelectionStage("article-list");
        var timer = Stopwatch.StartNew();
        Catalog? previous = null;
        string reason = "list-changing";
        while (timer.ElapsedMilliseconds < 3500)
        {
            Thread.Sleep(250);
            window.EnsureAvailable();
            try
            {
                var current = CatalogNavigation.ProfileDocument(window.Root);
                if (current == null) { previous = null; reason = "profile-changed"; continue; }
                var (list, _) = Read(current);
                if (previous != null && Automation.Compare(current, document) && SameList(previous, list))
                {
                    _ = Choose(list, sample);
                    return (current, list);
                }
                document = current;
                previous = list;
                reason = "list-changing";
            }
            catch (ElementNotAvailableException) { previous = null; reason = "list-changing"; }
            catch (InvalidOperationException error) when (error.Message is "list-loading" or "list-incomplete")
            {
                previous = null;
                reason = error.Message;
            }
        }
        throw new InvalidOperationException(reason);
    }

    public static ArticlePage Prepare(Request request)
    {
        DateOnly? sample = null;
        if (request.Operation is "sample-article" or "sample-capture")
        {
            sample = request.SampleDay ?? throw new InvalidOperationException("missing-sample-day");
            if (sample >= DateOnly.FromDateTime(DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8)).DateTime))
                throw new InvalidOperationException("non-historical-sample");
            var opened = ArticlePage.Find(request.Account, request.Profile, sample);
            if (opened != null)
            {
                CatalogNavigation.ActivateArticle(opened);
                return opened;
            }
        }
        Program.SelectionStage("profile");
        var window = CatalogNavigation.Open(request.Account, request.Tesseract, request.Profile, confirmFresh: !sample.HasValue).Browser;
        Program.SelectionStage("articles-tab");
        var (document, list) = Candidate(window, sample);
        if (CatalogNavigation.ProfileDocument(window.Root) is not { } current || !Automation.Compare(document, current))
            throw new InvalidOperationException("profile-changed");
        Program.SelectionStage("article-tabs");
        var before = BrowserTabs.Snapshot(window);
        var managed = ManagedTabs.Load();
        var (_, card) = Choose(list, sample);
        AutomationElement RecheckCard()
        {
            if (CatalogNavigation.ProfileDocument(window.Root) is not { } visible || !Automation.Compare(document, visible))
                throw new InvalidOperationException("profile-changed");
            var (latest, elements) = Read(visible);
            if (!SameList(list, latest)) throw new InvalidOperationException("list-changing");
            return elements[Choose(latest, sample).Index];
        }

        string? selected = null;
        string label = BrowserTabs.Normalize(card.Title);
        if (list.ReachedEnd && list.Items.Count(item => BrowserTabs.Normalize(item.Card.Title) == label) == 1)
        {
            var existing = ArticlePage.Find(request.Account, request.Profile, card.Published.Day);
            if (existing != null && existing.Matches(card))
            {
                RecheckCard();
                var articleWindow = CatalogNavigation.ArticleWindow(existing);
                return managed != null && Automation.Compare(articleWindow.Root, window.Root)
                    ? managed.Finish(window, before, existing, false, sample.HasValue) : existing;
            }
            try { selected = BrowserTabs.Select(window, card.Title, request.Tesseract ?? "", () => RecheckCard()); }
            catch (InvalidOperationException error) when (error.Message is "ambiguous-tab" or "tab-title-unknown")
            {
                // A title does not prove which tab to use. Invoke the catalog card.
            }
        }
        uint tick = CatalogSearch.InputTick();
        if (selected == null)
        {
            Program.SelectionStage("open-article");
            CatalogNavigation.OpenItem(window, document, RecheckCard(), tick);
        }
        Program.SelectionStage("article-detail");
        (Article Article, string Tab)? lastRead = null;
        string profileTab = before.Single(tab => tab.Active).Key;
        for (int attempt = 0; attempt < 20; attempt++)
        {
            Thread.Sleep(300);
            if (CatalogSearch.InputTick() != tick) throw new InvalidOperationException("input-changed");
            ArticlePage? page;
            string active;
            try
            {
                window.EnsureAvailable();
                page = ArticlePage.InWindow(window.Root, request.Account);
                if (page == null || !page.Matches(card)) { lastRead = null; continue; }
                active = BrowserTabs.Snapshot(window).Single(tab => tab.Active).Key;
            }
            catch (Exception error) when (error is ElementNotAvailableException or InvalidOperationException)
            {
                lastRead = null;
                continue;
            }
            if (active == profileTab || selected != null && active != selected)
                throw new InvalidOperationException("candidate-not-confirmed");
            var currentPage = (page.Article, active);
            if (lastRead != currentPage) { lastRead = currentPage; continue; }
            return managed?.Finish(window, before, page, !before.Any(tab => tab.Key == active), sample.HasValue) ?? page;
        }
        throw new InvalidOperationException("candidate-not-confirmed");
    }
}
