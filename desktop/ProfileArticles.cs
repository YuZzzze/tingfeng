using System;
using System.Collections.Generic;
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
        foreach (AutomationElement element in document.FindAll(TreeScope.Descendants, Condition.TrueCondition))
        {
            var info = element.Current;
            if (info.ControlType == ControlType.TabItem && info.Name == "文章" && info.ClassName.Split(' ').Contains("active"))
                inList = true;
            if (!inList || info.ControlType == ControlType.TabItem) continue;
            if (info.ClassName.StartsWith("os-scrollbar")) break;
            if (info.ControlType == ControlType.Text)
            {
                if (info.Name is "没有更多" or "已无更多" || (info.Name == "正在加载..." && info.IsOffscreen)) break;
                day = Day(info.Name.Trim(), now);
                continue;
            }
            if (info.ControlType != ControlType.Button || !info.ClassName.Split(' ').Contains("article-item") || day == null)
                throw new InvalidOperationException("unknown-list-row");
            string title = Regex.Split(info.Name.Trim(), @"\s+阅读\s*\d")[0].Trim();
            if (title.Length == 0 || day > DateOnly.FromDateTime(now.DateTime)) throw new InvalidOperationException("invalid-list-item");
            items.Add(new Item(day.Value, title, element));
        }
        if (items.Count < 2 || items[0].Button.Current.IsOffscreen) throw new InvalidOperationException("list-not-at-top");
        return items.ToArray();
    }

    private static Item[] Candidates(AutomationElement document, DateOnly? sample)
    {
        Thread.Sleep(550);
        var first = Read(document);
        Thread.Sleep(220);
        var second = Read(document);
        if (!first.Select(entry => (entry.Day, entry.Title)).SequenceEqual(second.Select(entry => (entry.Day, entry.Title))))
            throw new InvalidOperationException("list-changing");
        var day = sample ?? second.Max(entry => entry.Day);
        if (second[^1].Day >= day) throw new InvalidOperationException("day-incomplete");
        return second.Where(entry => entry.Day == day).ToArray();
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
        CatalogNavigation.Open(request.Account, request.Tesseract, request.Profile);
        var document = CatalogNavigation.ArticlesTab();
        var items = Candidates(document, sample);
        if (items.Length == 0) throw new InvalidOperationException("no-candidates");
        if (items.Length > 1) throw new InvalidOperationException("multiple-candidates");
        var candidate = items[0];
        var window = CatalogNavigation.CatalogWindow(document);
        var before = BrowserTabs.Snapshot(window);
        var managed = ManagedTabs.Load();
        var existing = ArticlePage.Find(request.Account, request.Profile, candidate.Day);
        if (existing != null && existing.Matches(candidate))
        {
            var root = CatalogNavigation.ActivateArticle(existing);
            if (managed != null && Automation.Compare(root, window.Root))
                return managed.Finish(window, before, existing, false, sample.HasValue);
            return existing;
        }
        bool created = !BrowserTabs.Select(window, candidate.Title, request.Tesseract ?? "");
        if (created) CatalogNavigation.OpenItem(document, candidate);
        Article? lastRead = null;
        for (int attempt = 0; attempt < 20; attempt++)
        {
            Thread.Sleep(300);
            ArticlePage? page;
            try
            {
                window.EnsureActive();
                page = ArticlePage.InWindow(window.Root, request.Account);
            }
            catch (Exception error) when (error is ElementNotAvailableException or InvalidOperationException)
            {
                lastRead = null;
                continue;
            }
            if (page == null || !page.Matches(candidate)) { lastRead = null; continue; }
            if (lastRead != page.Article) { lastRead = page.Article; continue; }
            return managed?.Finish(window, before, page, created, sample.HasValue) ?? page;
        }
        throw new InvalidOperationException("candidate-not-confirmed");
    }
}
