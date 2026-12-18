using System;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

internal static class LiveArticle
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool PostMessage(IntPtr window, uint message, IntPtr key, IntPtr data);

    private static bool Transient(Exception error) => error is ElementNotAvailableException or COMException or InvalidOperationException;

    private static ArticlePage? Reload(ArticlePage page, DesktopProfile profile)
    {
        var root = CatalogNavigation.Browsers(profile).Single(browser =>
            ArticlePage.InWindow(browser, page.Article.Account)?.Article == page.Article);
        if (root.Current.BoundingRectangle.IsEmpty) return null;
        CrashRecovery.Remember(root, page.Article);
        var handle = new IntPtr(root.Current.NativeWindowHandle);
        var initial = page.Document.GetRuntimeId();
        var header = new PropertyCondition(AutomationElement.AutomationIdProperty, "js_name");
        var originalHeader = page.Document.FindFirst(TreeScope.Descendants, header)?.GetRuntimeId();
        const uint keyDown = 0x100, keyUp = 0x101;
        const int refreshKey = 0x74;
        if (handle == IntPtr.Zero || !root.Current.IsEnabled || root.Current.IsOffscreen ||
            !PostMessage(handle, keyDown, refreshKey, 0x3F0001) || !PostMessage(handle, keyUp, refreshKey, unchecked((int)0xC03F0001)))
            return null;
        for (int attempt = 0; attempt < 36; attempt++)
        {
            Thread.Sleep(225);
            try
            {
                var fresh = ArticlePage.InWindow(root, page.Article.Account);
                if (fresh == null) continue;
                if (fresh.Article != page.Article) return null;
                if (fresh.Document.GetRuntimeId().SequenceEqual(initial) && (originalHeader == null ||
                    fresh.Document.FindFirst(TreeScope.Descendants, header)?.GetRuntimeId().SequenceEqual(originalHeader) != false))
                {
                    if (attempt == 17 && !CatalogNavigation.IsForeground(root)) CatalogNavigation.ActivateArticle(fresh);
                    continue;
                }
                if (fresh.Comments() != null)
                {
                    Thread.Sleep(400);
                    return fresh;
                }
            }
            catch (Exception error) when (Transient(error)) { }
        }
        return null;
    }

    private static ArticleComments? Load(ArticlePage page)
    {
        int expansions = 0;
        for (int attempt = 0; attempt < 20; attempt++)
        {
            try
            {
                var comments = page.Comments();
                if (comments?.Summary.Folded == 0) return comments;
                if (comments != null)
                {
                    if (expansions >= 6) return null;
                    var link = comments.Expanders.First();
                    if (link.Current.IsEnabled && link.Current.ClassName.Split(' ').Contains("dicuss_reply_more") &&
                        link.Current.Name == link.Cached.Name && link.TryGetCurrentPattern(InvokePattern.Pattern, out var expand))
                    {
                        ((InvokePattern)expand).Invoke();
                        expansions++;
                        Thread.Sleep(850);
                        continue;
                    }
                }
            }
            catch (Exception error) when (Transient(error)) { }
            Thread.Sleep(180);
        }
        return null;
    }

    public static object Execute(Request request)
    {
        var target = request.Target ?? throw new InvalidOperationException("missing-article");
        if (target.Account != CatalogNavigation.Account || request.Account != target.Account) throw new InvalidOperationException("wrong-account");
        var profile = request.Profile ?? throw new InvalidOperationException("missing-profile");
        Window.ValidateProfile(profile);
        if (request.Operation == "refresh")
            return CrashRecovery.Check(profile, target, reload: true) ?? new { status = "unreadable" };
        ArticlePage? page = null;
        for (int attempt = 0; attempt < 6 && page == null; attempt++)
        {
            if (attempt > 0) Thread.Sleep(250);
            try { page = ArticlePage.Find(request.Account, request.Profile); }
            catch (Exception error) when (Transient(error)) { }
        }
        if (page == null && request.Operation == "read")
            return CrashRecovery.Check(profile, target, reload: false) ?? new { status = "unreadable" };
        if (page == null) return new { status = "unreadable" };
        if (page.Article != target) return new { status = "wrong-article" };
        if (request.Operation == "read")
        {
            if (request.Recover) page = CatalogNavigation.RestoreArticle(page);
            if (page.Article != target) return new { status = "wrong-article" };
            var fresh = Reload(page, profile);
            if (fresh == null)
                return CrashRecovery.Check(profile, target, reload: false) ?? new { status = "refresh-unconfirmed" };
            page = fresh;
        }
        var comments = Load(page);
        if (comments == null) return new { status = "partial" };
        var entries = comments.Entries().ToArray();
        if (request.Operation == "read")
            return new { status = "complete", article = target, rows = entries.Select(entry => entry.Data), emptyConfirmed = false };
        var match = entries.Single(entry => entry.Data.Author && entry.Data.OccurrenceId == request.OccurrenceId);
        var image = AuthorSample.Take(page, match.Source, request.Tesseract ?? "");
        return new { status = "captured", article = target, match.Data.OccurrenceId, originalPng = image.Png,
            body = match.Data.Body, ocrBody = image.Text };
    }
}
