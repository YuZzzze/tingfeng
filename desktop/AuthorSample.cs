using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

internal static class AuthorSample
{
    private static string Normalize(string text) => Regex.Replace(text.Normalize(), @"\s+", "");

    private static string Recognize(Bitmap image, Rectangle region, string mode, string tesseract)
    {
        if (!new Rectangle(Point.Empty, image.Size).Contains(region)) return "";
        using var enlarged = new Bitmap(region.Width * 2, region.Height * 2);
        using (var graphics = Graphics.FromImage(enlarged))
        {
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.DrawImage(image, new Rectangle(0, 0, enlarged.Width, enlarged.Height), region, GraphicsUnit.Pixel);
        }
        var words = CatalogSearch.Read(enlarged, mode, tesseract).Split('\n').Select(line => line.TrimEnd('\r').Split('\t'))
            .Where(fields => fields.Length == 12 && fields[0] == "5").Select(fields => fields[11]);
        return Normalize(string.Concat(words));
    }

    private static (byte[] Png, string Text) Verify(Bitmap image, Rectangle avatar, ArticleComments.Row row, string tesseract)
    {
        int height = row.Reply ? (int)Math.Round(avatar.Height * 4.0 / 3) : avatar.Height;
        int left = avatar.Right + 2;
        int headerHeight = (int)Math.Round(height * 0.88);
        int available = image.Width - left;
        var header = Recognize(image, new Rectangle(left, 0, Math.Min(height * 7, available), headerHeight), "6", tesseract);
        if (!header.Contains(CatalogNavigation.Account + "作者") || !header.Contains(Normalize(row.Time!)))
            throw new InvalidOperationException("sample-header-mismatch");
        var expected = Normalize(row.Body!);
        if (expected.Length == 0 || image.Height <= headerHeight) throw new InvalidOperationException("sample-size");
        int bodyTop = (int)Math.Round(height * (row.Reply ? 0.86 : 0.88));
        int bodyWidth = Math.Min(available, row.Reply ? (int)Math.Round(height * (expected.Length * 0.474 + 0.70))
            : (int)Math.Ceiling(height * (expected.Length * 0.55 + 1.1)));
        int bodyHeight = Math.Min(image.Height - bodyTop, (int)Math.Round(height * (row.Reply ? 0.88 : 0.84)));
        var body = new Rectangle(left, bodyTop, bodyWidth, bodyHeight);
        string detected = expected.Length <= 10 ? Recognize(image, body, "8", tesseract) : "";
        if (detected != expected && expected.Length <= 10)
        {
            var narrow = body;
            narrow.Width = Math.Min(available, (int)Math.Round(height * (expected.Length * 0.474 + 0.385)));
            detected = Recognize(image, narrow, "8", tesseract);
        }
        if (detected != expected)
        {
            body = new Rectangle(left, bodyTop, available, image.Height - bodyTop);
            detected = Recognize(image, body, "6", tesseract);
        }
        if (detected != expected) throw new InvalidOperationException("sample-body-mismatch");
        int width = Math.Min(available, Math.Max(height * 7, body.Width));
        using var crop = image.Clone(new Rectangle(0, 0, left + width, image.Height), image.PixelFormat);
        return (Screenshot.Png(crop), detected);
    }

    private static Rectangle Bounds(Window window, ArticlePage page, ArticleComments.Row row)
    {
        window.EnsureActive();
        var area = Window.VisibleBounds(row.Container);
        var avatar = Window.VisibleBounds(row.Avatar);
        if (!Window.VisibleBounds(page.Document).Contains(area) || !area.Contains(avatar) || row.Avatar.Current.Name != row.Label ||
            area.Width > 3000 || area.Height > 2000 || ArticlePage.InWindow(window.Root, page.Article.Account)?.Article != page.Article)
            throw new InvalidOperationException("row-changed");
        area.Inflate(-2, -2);
        if (Normalize(row.Body!).Length <= 10)
        {
            int scale = row.Reply ? (int)Math.Round(avatar.Height * 4.0 / 3) : avatar.Height;
            area.Width = Math.Min(area.Width, avatar.Right - area.Left + 2 + scale * 7);
        }
        if (!area.Contains(avatar)) throw new InvalidOperationException("incomplete-avatar");
        window.EnsureClear(area);
        return area;
    }

    public static byte[] Take(ArticlePage page, string tesseract)
    {
        var comments = page.Comments() ?? throw new InvalidOperationException("comments-not-verified");
        var row = comments.Authors.FirstOrDefault(entry => !entry.Reply && Normalize(entry.Body!).Length is > 0 and <= 10)
            ?? throw new InvalidOperationException("author-not-found");
        return Take(page, row, tesseract).Png;
    }

    public static (byte[] Png, string Text) Take(ArticlePage page, ArticleComments.Row row, string tesseract)
    {
        if (!Path.IsPathFullyQualified(tesseract) || !File.Exists(tesseract) ||
            !string.Equals(Path.GetFileName(tesseract), "tesseract.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("ocr-unconfigured");
        if (row.Body == null || row.Time == null) throw new InvalidOperationException("not-author");
        var window = Window.FromArticle(page);
        if (row.Container.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var pattern))
        {
            window.EnsureActive();
            ((ScrollItemPattern)pattern).ScrollIntoView();
            Thread.Sleep(550);
        }
        var area = Bounds(window, page, row);
        var avatar = Window.VisibleBounds(row.Avatar);
        using var image = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb);
        using (var graphics = Graphics.FromImage(image)) graphics.CopyFromScreen(area.Location, Point.Empty, area.Size);
        if (Bounds(window, page, row) != area || avatar != Window.VisibleBounds(row.Avatar)) throw new InvalidOperationException("moved-row");
        avatar.Offset(-area.Left, -area.Top);
        return Verify(image, avatar, row, tesseract);
    }
}
