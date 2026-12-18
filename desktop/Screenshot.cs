using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Automation;

internal static class Screenshot
{
    internal static byte[] Png(Bitmap bitmap)
    {
        using var output = new MemoryStream();
        bitmap.Save(output, ImageFormat.Png);
        return output.ToArray();
    }

    private static Rectangle BodyBounds(Window window, AutomationElement panel, AutomationElement row, Rectangle area)
    {
        if (!Window.VisibleBounds(panel).Contains(area) || area.Width > 4096 || area.Height > 4096 ||
            Window.VisibleBounds(row) != area) throw new InvalidOperationException();
        foreach (string role in new[] { "avatar", "authorBadge", "time", "body" })
        {
            if (!area.Contains(Window.VisibleBounds(window.Require(row, role)))) throw new InvalidOperationException();
        }
        foreach (var neighbor in window.Rows(panel, "commentPrefix"))
        {
            if (neighbor.Current.AutomationId == row.Current.AutomationId || neighbor.Current.IsOffscreen) continue;
            if (Window.VisibleBounds(neighbor).IntersectsWith(area)) throw new InvalidOperationException();
        }
        var body = Window.VisibleBounds(window.Require(row, "body"));
        body.Offset(-area.Left, -area.Top);
        window.EnsureClear(area);
        return body;
    }

    public static (byte[] Original, byte[] Body) Take(Window window, AutomationElement panel, AutomationElement row)
    {
        var area = Window.VisibleBounds(row);
        var body = BodyBounds(window, panel, row, area);
        using var image = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb);
        using (var graphics = Graphics.FromImage(image))
        {
            graphics.CopyFromScreen(area.Location, Point.Empty, area.Size, CopyPixelOperation.SourceCopy);
        }
        if (BodyBounds(window, panel, row, area) != body) throw new InvalidOperationException();
        using var text = image.Clone(body, image.PixelFormat);
        return (Png(image), Png(text));
    }
}
