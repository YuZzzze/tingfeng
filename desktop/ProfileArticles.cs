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
    internal record Item(DateOnly Day, string Title, AutomationElement Button);

    private static DateOnly Day(string label, DateTimeOffset now)
    {
        var today = DateOnly.FromDateTime(now.DateTime);
        if (label == "昨天") return today.AddDays(-1);
        if (label is "今天" or "刚刚" || Regex.IsMatch(label, @"^(?:[01]\d|2[0-3]):[0-5]\d$")) return today;
        var recent = Regex.Match(label, @"^(\d+)(分钟|小时)前$");
        if (recent.Success)
        {
            int units = int.Parse(recent.Groups[1].Value, CultureInfo.InvariantCulture);
            var instant = now.AddMinutes(-units * (recent.Groups[2].Value == "分钟" ? 1 : 60));
            return DateOnly.FromDateTime(instant.DateTime);
        }
        if (label.Length == 3 && label.StartsWith("星期"))
        {
            int weekday = "日一二三四五六".IndexOf(label[2]);
            if (weekday < 0) throw new InvalidOperationException("invalid-weekday");
            int distance = ((int)today.DayOfWeek - weekday + 7) % 7;
            return today.AddDays(distance == 0 ? -7 : -distance);
        }
        if (DateOnly.TryParseExact(label, "yyyy年M月d日", CultureInfo.InvariantCulture, DateTimeStyles.None, out var full)) return full;
        for (int year = today.Year; year >= today.Year - 1; year--)
        {
            if (DateOnly.TryParseExact($"{year}年{label}", "yyyy年M月d日", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)
                && day <= today) return day;
        }
        throw new InvalidOperationException("unknown-day-label");
    }

    private static Item[] Read(AutomationElement document)
    {
        var now = DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8));
        var items = new List<Item>();
        DateOnly? day = null;
        bool inList = false;
        // Fetch each list snapshot in one UIA request, not one round trip per
        // property while the page is still rendering.
        var cache = new CacheRequest();
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ClassNameProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        using var active = cache.Activate();
        foreach (AutomationElement element in document.FindAll(TreeScope.Descendants, Condition.TrueCondition))
        {
            var info = element.Cached;
            if (info.ControlType == ControlType.TabItem && info.Name == "文章" && info.ClassName.Split(' ').Contains("active"))
                inList = true;
            if (!inList || info.ControlType == ControlType.TabItem) continue;
            if (info.ClassName.StartsWith("os-scrollbar")) break;
            if (info.ControlType == ControlType.Text)
            {
                if (info.Name is "没有更多" or "已无更多") break;
                if (info.Name is "正在加载..." or "正在加载…")
                {
                    if (info.IsOffscreen) break;
                    throw new InvalidOperationException("list-loading");
                }
                day = Day(info.Name.Trim(), now);
                continue;
            }
            if (info.ControlType != ControlType.Button || !info.ClassName.Split(' ').Contains("article-item") || day == null)
                throw new InvalidOperationException("unknown-list-row");
            string title = Regex.Split(info.Name.Trim(), @"\s+阅读\s*\d")[0].Trim();
            if (title.Length == 0 || day > DateOnly.FromDateTime(now.DateTime)) throw new InvalidOperationException("invalid-list-item");
            items.Add(new Item(day.Value, title, element));
        }
        if (items.Count < 2) throw new InvalidOperationException("list-loading");
        if (items[0].Button.Cached.IsOffscreen) throw new InvalidOperationException("list-not-at-top");
        return items.ToArray();
    }

    private static Item Choose(Item[] items, DateOnly? sample)
    {
        var day = sample ?? items.Max(entry => entry.Day);
        if (items[^1].Day >= day) throw new InvalidOperationException("day-incomplete");
        var matches = items.Where(entry => entry.Day == day).ToArray();
        if (matches.Length == 0) throw new InvalidOperationException("no-candidates");
        if (matches.Length > 1) throw new InvalidOperationException("multiple-candidates");
        return matches[0];
    }

    private static (AutomationElement Document, Item Candidate) Candidate(Window window, DateOnly? sample)
    {
        var document = CatalogNavigation.ArticlesTab(window);
        Program.SelectionStage("article-list");
        var timer = Stopwatch.StartNew();
        Item[]? previous = null;
        while (timer.ElapsedMilliseconds < 3500)
        {
            Thread.Sleep(250);
            window.EnsureAvailable();
            try
            {
                var current = CatalogNavigation.ProfileDocument(window.Root);
                if (current == null) { previous = null; continue; }
                var items = Read(current);
                if (previous != null && Automation.Compare(current, document) &&
                    previous.Select(item => (item.Day, item.Title))
                    .SequenceEqual(items.Select(item => (item.Day, item.Title))))
                    return (current, Choose(items, sample));
                document = current;
                previous = items;
            }
            catch (ElementNotAvailableException) { previous = null; }
            catch (InvalidOperationException error) when (error.Message is "list-loading" or "day-incomplete")
            {
                previous = null;
            }
        }
        throw new InvalidOperationException("list-changing");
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
        var window = CatalogNavigation.Open(request.Account, request.Tesseract, request.Profile).Browser;
        Program.SelectionStage("articles-tab");
        var (document, candidate) = Candidate(window, sample);
        if (CatalogNavigation.ProfileDocument(window.Root) is not { } current || !Automation.Compare(document, current))
            throw new InvalidOperationException("profile-changed");
        Program.SelectionStage("article-tabs");
        var before = BrowserTabs.Snapshot(window);
        var managed = ManagedTabs.Load();
        var existing = ArticlePage.Find(request.Account, request.Profile, candidate.Day);
        if (existing != null && existing.Matches(candidate))
        {
            var articleWindow = CatalogNavigation.ArticleWindow(existing);
            if (managed != null && Automation.Compare(articleWindow.Root, window.Root))
                return managed.Finish(window, before, existing, false, sample.HasValue);
            return existing;
        }
        var selected = BrowserTabs.Select(window, candidate.Title, request.Tesseract ?? "");
        if (selected == null)
        {
            Program.SelectionStage("open-article");
            // Reading other tab labels may require OCR. Recheck the list immediately
            // before invoking a button in case a new article arrived in the meantime.
            var latest = Choose(Read(document), sample);
            if (latest.Day != candidate.Day || latest.Title != candidate.Title)
                throw new InvalidOperationException("list-changing");
            // A re-render can replace the button. Invoke only the fresh, unique
            // result from the same verified profile and list.
            CatalogNavigation.OpenItem(window, document, latest);
        }
        Program.SelectionStage("article-detail");
        Article? lastRead = null;
        for (int attempt = 0; attempt < 20; attempt++)
        {
            Thread.Sleep(300);
            ArticlePage? page;
            try
            {
                window.EnsureAvailable();
                page = ArticlePage.InWindow(window.Root, request.Account);
            }
            catch (Exception error) when (error is ElementNotAvailableException or InvalidOperationException)
            {
                lastRead = null;
                continue;
            }
            if (page == null || !page.Matches(candidate)) { lastRead = null; continue; }
            if (lastRead != page.Article) { lastRead = page.Article; continue; }
            if (selected != null && !BrowserTabs.Snapshot(window).Any(tab => tab.Active && tab.Key == selected))
                throw new InvalidOperationException("tab-changed");
            return managed?.Finish(window, before, page, selected == null, sample.HasValue) ?? page;
        }
        throw new InvalidOperationException("candidate-not-confirmed");
    }
}
