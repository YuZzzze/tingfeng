using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows.Automation;

internal sealed class ArticleComments
{
    internal record Row(AutomationElement Container, AutomationElement Avatar, string Label, bool Reply, string? Body, string? Time);
    internal record Counts(int Total, int Loaded, int Replies, int Folded, int Copies, int AuthorMarkers);

    private sealed class Copy
    {
        public List<Row> Rows { get; } = [];
        public List<AutomationElement> Expanders { get; } = [];
        public int Folded { get; set; }
    }

    private readonly List<Copy> copies = [];
    public IEnumerable<Row> Authors => copies.SelectMany(copy => copy.Rows).Where(row => row.Body != null);
    public IEnumerable<AutomationElement> Expanders => copies.SelectMany(copy => copy.Expanders);
    public Counts Summary { get; private set; } = null!;

    private static string NormalizeBody(string body) => Regex.Replace(body.Normalize(), @"\s+", "");

    public IEnumerable<(Comment Data, Row Source)> Entries()
    {
        var seen = new Dictionary<string, int>();
        foreach (var row in copies[0].Rows)
        {
            bool author = row.Body != null;
            string body = row.Body ?? "";
            string fingerprint = author ? (row.Reply ? "reply:" : "author:") +
                Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(NormalizeBody(body)))) : "reader";
            int ordinal = seen.GetValueOrDefault(fingerprint) + 1;
            seen[fingerprint] = ordinal;
            yield return (new Comment($"{fingerprint}:{ordinal}", author, body, row.Time ?? ""), row);
        }
    }

    internal static bool UniqueAuthorBody(IEnumerable<(bool Reply, string? Body)> rows, bool reply, string body)
    {
        string normalized = NormalizeBody(body);
        return rows.Count(row => row.Reply == reply && row.Body != null && NormalizeBody(row.Body) == normalized) == 1;
    }

    public (Comment Data, Row Source)? CaptureEntry(string? occurrenceId)
    {
        var match = Entries().SingleOrDefault(entry => entry.Data.Author && entry.Data.OccurrenceId == occurrenceId);
        if (match.Source?.Body == null ||
            !UniqueAuthorBody(copies[0].Rows.Select(row => (row.Reply, row.Body)), match.Source.Reply, match.Source.Body))
            return null;
        return match;
    }

    public string AuthorDigest()
    {
        var rows = copies[0].Rows.Where(row => row.Body != null)
            .Select(row => new { row.Reply, row.Body }).OrderBy(row => row.Reply).ThenBy(row => row.Body, StringComparer.Ordinal);
        return Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(rows)));
    }

    private static bool IsEmbeddedContent(AutomationElement group)
    {
        if (group.FindFirst(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.AutomationIdProperty, "ad_container")) != null) return true;
        var children = group.FindAll(TreeScope.Descendants, Condition.TrueCondition);
        return children.Count == 1 && children[0].Current.ControlType == ControlType.Document &&
            children[0].Current.AutomationId == "RootWebArea";
    }

    public static ArticleComments? Read(string account, AutomationElement[] tree)
    {
        var result = new ArticleComments();
        var counts = new List<int>();
        var copies = result.copies;
        AutomationElement? pending = null;
        foreach (var item in tree)
        {
            var info = item.Cached;
            var classes = info.ClassName.Split(' ');
            if (classes.Contains("rich_media_extra_title_pc") || classes.Contains("sns_sc_comment_btn"))
            {
                var match = Regex.Match(info.Name, @"^留言\s*(\d+)$");
                if (!match.Success || pending != null) return null;
                counts.Add(int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture));
                if (classes.Contains("rich_media_extra_title_pc")) copies.Add(new Copy());
            }
            if (copies.Count == 0) continue;
            var copy = copies[^1];
            if (classes.Contains("dicuss_reply_more"))
            {
                var more = Regex.Match(info.Name, @"^(\d+)条回复$");
                if (!more.Success) return null;
                copy.Folded += int.Parse(more.Groups[1].Value, CultureInfo.InvariantCulture);
                copy.Expanders.Add(item);
            }
            if (classes.Contains("discuss_media"))
            {
                if (pending != null) return null;
                if (classes.Contains("discuss_media_no_padding") && IsEmbeddedContent(item)) continue;
                pending = item;
            }
            if (!classes.Contains("discuss_user_avatar")) continue;
            if (pending == null || string.IsNullOrWhiteSpace(info.Name)) return null;
            var parts = info.Name.Split('，', 4);
            bool author = parts.Length == 4 && parts[0] == account && parts[1] == "作者" &&
                !string.IsNullOrWhiteSpace(parts[2]) && !string.IsNullOrWhiteSpace(parts[3]);
            bool reply = pending.Cached.ClassName.Split(' ').Contains("js_reply_item");
            copy.Rows.Add(new Row(pending, item, info.Name, reply, author ? parts[3] : null, author ? parts[2] : null));
            pending = null;
        }
        // The standalone view exposes counters during rendering. An agreeing
        // zero currently has no separate, verified empty-state control.
        if (pending != null || copies.Count == 0 || counts.Count < 2 || counts[0] == 0 ||
            counts.Any(count => count != counts[0])) return null;
        var primary = copies[0];
        foreach (var copy in copies)
        {
            if (copy.Rows.Count + copy.Folded != counts[0] || copy.Folded != primary.Folded ||
                !copy.Rows.Select(row => (row.Label, row.Reply)).SequenceEqual(primary.Rows.Select(row => (row.Label, row.Reply)))) return null;
        }
        result.Summary = new Counts(counts[0], primary.Rows.Count, primary.Rows.Count(row => row.Reply),
            primary.Folded, copies.Count, primary.Rows.Count(row => row.Body != null));
        return result;
    }
}
