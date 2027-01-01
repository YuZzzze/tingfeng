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

    private static string Recognize(Bitmap image, Rectangle region, string mode, Func<Bitmap, string, string> read)
    {
        if (region.Width <= 0 || region.Height <= 0 || !new Rectangle(Point.Empty, image.Size).Contains(region)) return "";
        using var enlarged = new Bitmap(region.Width * 2, region.Height * 2);
        using (var graphics = Graphics.FromImage(enlarged))
        {
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.DrawImage(image, new Rectangle(0, 0, enlarged.Width, enlarged.Height), region, GraphicsUnit.Pixel);
        }
        var words = read(enlarged, mode).Split('\n').Select(line => line.TrimEnd('\r').Split('\t'))
            .Where(fields => fields.Length == 12 && fields[0] == "5").Select(fields => fields[11]);
        return Normalize(string.Concat(words));
    }

    private static Rectangle? LinkIcon(Bitmap image, Rectangle body, int scale)
    {
        if (body.Height > scale * 1.2 || body.Width > scale * 32) return null;
        int start = body.Left, top = body.Bottom, bottom = body.Top;
        int lastLinkEnd = -scale;
        for (int column = body.Left; column < body.Right; column++)
        {
            bool blue = false;
            for (int line = body.Top; line < body.Bottom; line++)
            {
                var pixel = image.GetPixel(column, line);
                if (pixel.B - pixel.R < 30 || pixel.G <= pixel.R || pixel.B - pixel.G < 14) continue;
                blue = true;
                top = Math.Min(top, line);
                bottom = Math.Max(bottom, line + 1);
            }
            if (blue) continue;
            if (column > start)
            {
                var run = Rectangle.FromLTRB(start, top, column, bottom);
                if (start - lastLinkEnd < scale * 0.2 && run.Width >= scale * 0.18 && run.Width <= scale * 0.33 &&
                    run.Height >= scale * 0.18 && run.Height <= scale * 0.33 && run.Bottom <= body.Top + scale * 0.46)
                    return run;
                if (run.Width >= scale * 0.25 && run.Height >= scale * 0.35) lastLinkEnd = column;
            }
            start = column + 1;
            top = body.Bottom;
            bottom = body.Top;
        }
        return null;
    }

    private static string ReadBody(Bitmap image, Rectangle body, int scale, bool reply, string expected, Func<Rectangle, string, string> read)
    {
        string Message(string text)
        {
            if (!reply || text == expected || !text.StartsWith("回复", StringComparison.Ordinal)) return text;
            int separator = text.IndexOfAny([':', '：'], 2);
            return separator is > 2 and <= 34 ? text[(separator + 1)..] : text;
        }

        var detected = Message(read(body, "6"));
        if (detected == expected || LinkIcon(image, body, scale) is not { } icon) return detected;
        int padding = Math.Max(1, scale / 28);
        var before = Rectangle.FromLTRB(body.Left, body.Top, icon.Left - padding, body.Bottom);
        var after = Rectangle.FromLTRB(icon.Right + padding, body.Top, body.Right, body.Bottom);
        if (before.Width <= 0 || after.Width <= 0) return detected;
        var first = read(before, "7");
        var second = read(after, "7");
        if (first.Length == 0 || second.Length == 0) return detected;
        return Message(first + second);
    }

    private static (byte[] Png, string Text) Verify(Bitmap image, Rectangle avatar, ArticleComments.Row row, Func<Bitmap, string, string> read)
    {
        string Read(Rectangle region, string mode) => Recognize(image, region, mode, read);

        int height = row.Reply ? (int)Math.Round(avatar.Height * 4.0 / 3) : avatar.Height;
        int left = avatar.Right + 2;
        int headerHeight = (int)Math.Round(height * 0.88);
        int available = image.Width - left;
        var header = Read(new Rectangle(left, 0, Math.Min(height * 7, available), headerHeight), "6");
        if (header != CatalogNavigation.Account + "作者" + Normalize(row.Time!))
            throw new InvalidOperationException("sample-header-mismatch");
        var expected = Normalize(row.Body!);
        if (expected.Length == 0 || image.Height <= headerHeight) throw new InvalidOperationException("sample-size");
        int bodyTop = (int)Math.Round(height * (row.Reply ? 0.86 : 0.88));
        var body = new Rectangle(left, bodyTop, available, image.Height - bodyTop);
        string detected = "";
        if (!row.Reply && expected.Length <= 10)
        {
            var shortBody = new Rectangle(left, bodyTop,
                Math.Min(available, (int)Math.Ceiling(height * (expected.Length * 0.55 + 1.1))),
                Math.Min(body.Height, (int)Math.Round(height * 0.84)));
            detected = Read(shortBody, "8");
            if (detected != expected)
            {
                shortBody.Width = Math.Min(available, (int)Math.Round(height * (expected.Length * 0.474 + 0.385)));
                detected = Read(shortBody, "8");
            }
            if (detected == expected) body = shortBody;
        }
        if (detected != expected) detected = ReadBody(image, body, height, row.Reply, expected, Read);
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
        if (!row.Reply && Normalize(row.Body!).Length <= 10)
        {
            area.Width = Math.Min(area.Width, avatar.Right - area.Left + 2 + avatar.Height * 7);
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
        return Verify(image, avatar, row, (crop, mode) => CatalogSearch.Read(crop, mode, tesseract));
    }
}
