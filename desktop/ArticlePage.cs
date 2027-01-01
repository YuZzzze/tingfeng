using System;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web;
using System.Windows.Automation;

internal sealed record ArticlePage(Article Article, string Title, AutomationElement Document)
{
    private static string ArticleId(AutomationElement document)
    {
        if (!document.TryGetCurrentPattern(ValuePattern.Pattern, out var value) ||
            !Uri.TryCreate(((ValuePattern)value).Current.Value, UriKind.Absolute, out var address) ||
            address.Scheme != Uri.UriSchemeHttps || address.Host != "mp.weixin.qq.com" || address.AbsolutePath != "/s")
            throw new InvalidOperationException("article-address-unconfirmed");
        var query = HttpUtility.ParseQueryString(address.Query);
        string Field(string name, string format)
        {
            var values = query.GetValues(name);
            if (values is not { Length: 1 } || !Regex.IsMatch(values[0], format))
                throw new InvalidOperationException("article-id-unconfirmed");
            return values[0];
        }
        string publisher = Field("__biz", @"\A[A-Za-z0-9+/=_-]+\z");
        string message = Field("mid", @"\A[1-9][0-9]*\z");
        string index = Field("idx", @"\A[1-9][0-9]*\z");
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{publisher}:{message}:{index}")));
    }

    private static AutomationElement[] Snapshot(AutomationElement document)
    {
        var cache = new CacheRequest();
        foreach (var property in new[] { AutomationElement.ControlTypeProperty, AutomationElement.NameProperty,
            AutomationElement.ClassNameProperty, AutomationElement.AutomationIdProperty }) cache.Add(property);
        using var active = cache.Activate();
        return document.FindAll(TreeScope.Descendants, Condition.TrueCondition).Cast<AutomationElement>().ToArray();
    }

    private static ArticlePage? Read(AutomationElement document, string account)
    {
        var publisher = document.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "js_name"));
        if (publisher == null || publisher.Current.Name.Trim() != account) return null;
        string id = ArticleId(document);
        var snapshot = Snapshot(document);
        int content = Array.FindIndex(snapshot, item => item.Cached.AutomationId == "js_content");
        if (content < 1) return null;
        var items = snapshot.Take(content).Select(item => item.Cached).ToArray();
        int start = Array.FindIndex(items, info => info.AutomationId == "js_name");
        string title = items.Single(info => info.AutomationId == "activity-name").Name.Trim();
        if (start < 0 || items[start].Name.Trim() != account || title.Length == 0)
            throw new InvalidOperationException("article-header-unconfirmed");
        var times = items.Skip(start + 1).Where(info => info.ControlType == ControlType.Text)
            .Select(info => info.Name.Trim()).Where(text => Regex.IsMatch(text, @"^\d{4}年\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}$")).ToArray();
        if (times.Length != 1 || !DateTime.TryParseExact(times[0], "yyyy年M月d日 H:mm", CultureInfo.InvariantCulture,
            DateTimeStyles.AllowWhiteSpaces, out var date)) throw new InvalidOperationException("publish-time-unconfirmed");
        var published = new DateTimeOffset(date, TimeSpan.FromHours(8));
        if (published > DateTimeOffset.UtcNow || id != ArticleId(document)) throw new InvalidOperationException("article-changed");
        return new ArticlePage(new Article(account, id, published.ToUnixTimeMilliseconds()), title, document);
    }

    public static ArticlePage? InWindow(AutomationElement window, string account)
    {
        var documents = window.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
        ArticlePage? found = null;
        foreach (AutomationElement document in documents)
        {
            if (document.Current.IsOffscreen || string.IsNullOrWhiteSpace(document.Current.Name)) continue;
            var page = Read(document, account);
            if (page == null) continue;
            if (found != null) throw new InvalidOperationException("multiple-articles");
            found = page;
        }
        return found;
    }

    public static ArticlePage? Find(string account, DesktopProfile? profile, DateOnly? day = null)
    {
        if (account != CatalogNavigation.Account || !Environment.UserInteractive) throw new InvalidOperationException("invalid-target");
        if (profile != null) Window.ValidateProfile(profile);
        ArticlePage? found = null;
        foreach (var window in CatalogNavigation.Browsers(profile))
        {
            var info = window.Current;
            if (info.IsOffscreen || !info.IsEnabled) continue;
            var page = InWindow(window, account);
            if (page == null || (day.HasValue && page.Day != day)) continue;
            if (found != null && (found.Article != page.Article || found.Title != page.Title))
                throw new InvalidOperationException("multiple-articles");
            if (found != null) continue;
            found = page;
        }
        return found;
    }

    public DateOnly Day => DateOnly.FromDateTime(DateTimeOffset.FromUnixTimeMilliseconds(Article.PublishedAt).ToOffset(TimeSpan.FromHours(8)).DateTime);

    public bool Matches(ProfileArticles.Card card)
    {
        var published = DateTimeOffset.FromUnixTimeMilliseconds(Article.PublishedAt).ToOffset(TimeSpan.FromHours(8));
        return Day == card.Published.Day &&
            (!card.Published.Time.HasValue || TimeOnly.FromDateTime(published.DateTime) == card.Published.Time.Value) &&
            Regex.Replace(Title, @"\s+", " ") == Regex.Replace(card.Title, @"\s+", " ");
    }

    public ArticleComments? Comments()
    {
        if (Document.Current.IsOffscreen || ArticleId(Document) != Article.Id) return null;
        var comments = ArticleComments.Read(Article.Account, Snapshot(Document));
        return !Document.Current.IsOffscreen && ArticleId(Document) == Article.Id ? comments : null;
    }
}
