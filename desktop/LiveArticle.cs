using System;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

internal static class LiveArticle
{
    private static bool Transient(Exception error) => error is ElementNotAvailableException or COMException or InvalidOperationException;

    private static bool SendRefresh(AutomationElement root, ArticlePage page, BrowserTabs.View view)
    {
        var current = ArticlePage.InWindow(root, page.Article.Account);
        return current?.Article == page.Article && Automation.Compare(current.Document, page.Document) &&
            BrowserTabs.PostRefresh(root, view);
    }

    private static ArticlePage? Reload(ArticlePage page, DesktopProfile profile, out bool refreshed, out string reason)
    {
        refreshed = false;
        reason = "refresh-request-denied";
        var root = CatalogNavigation.Browsers(profile).Single(browser =>
            ArticlePage.InWindow(browser, page.Article.Account)?.Article == page.Article);
        CatalogNavigation.RestoreIfMinimized(root);
        var view = BrowserTabs.ActiveView(root);
        if (view == null)
        {
            reason = "refresh-view-unknown";
            return null;
        }
        CrashRecovery.Remember(root, page.Article, view);
        var initial = page.Document.GetRuntimeId();
        var header = new PropertyCondition(AutomationElement.AutomationIdProperty, "js_name");
        var originalHeader = page.Document.FindFirst(TreeScope.Descendants, header)?.GetRuntimeId();
        bool Unchanged(ArticlePage current) => current.Document.GetRuntimeId().SequenceEqual(initial) &&
            (originalHeader == null || current.Document.FindFirst(TreeScope.Descendants, header)?.GetRuntimeId().SequenceEqual(originalHeader) != false);
        uint tick = CatalogSearch.InputTick();
        if (!SendRefresh(root, page, view)) return null;
        var elapsed = Stopwatch.StartNew();
        long deadline = 9000;
        reason = "refresh-not-observed";
        bool mayRetry = originalHeader != null;
        while (elapsed.ElapsedMilliseconds < deadline)
        {
            Thread.Sleep(225);
            try
            {
                var fresh = ArticlePage.InWindow(root, page.Article.Account);
                if (fresh == null)
                {
                    reason = "refresh-document-unavailable";
                    mayRetry = false;
                    continue;
                }
                if (fresh.Article != page.Article)
                {
                    reason = "refresh-article-changed";
                    return null;
                }
                if (Unchanged(fresh))
                {
                    if (!mayRetry || elapsed.ElapsedMilliseconds < 3100) continue;
                    mayRetry = false;
                    // Some background Chromium tabs ignore F5 until the document
                    // regains focus. Never focus on a user's intervening input.
                    reason = "refresh-tab-changed";
                    if (!BrowserTabs.StillSelected(root, view)) return null;
                    reason = "refresh-input-changed";
                    if (CatalogSearch.InputTick() != tick) continue;
                    bool focused = CatalogNavigation.TryFocusDocument(root, fresh.Document, view, tick);
                    // UIA SetFocus can itself change the last-input timestamp. Once
                    // it settles, watch for new input during the identity recheck.
                    uint retryTick = focused ? CatalogSearch.InputTick() : tick;
                    var retry = ArticlePage.InWindow(root, page.Article.Account);
                    if (retry == null || !Unchanged(retry)) continue;
                    if (CatalogSearch.InputTick() != retryTick) continue;
                    reason = "refresh-document-changed";
                    if (retry.Article != page.Article || !Automation.Compare(fresh.Document, retry.Document)) return null;
                    reason = "refresh-retry-denied";
                    if (!SendRefresh(root, retry, view)) return null;
                    reason = focused ? "refresh-after-focus-unconfirmed" : "refresh-retry-unconfirmed";
                    deadline = Math.Min(12_000, elapsed.ElapsedMilliseconds + 8_000);
                    continue;
                }
                mayRetry = false;
                if (!BrowserTabs.StillSelected(root, view))
                {
                    refreshed = false;
                    reason = "refresh-tab-changed";
                    return null;
                }
                refreshed = true;
                reason = "refresh-comments-incomplete";
                if (fresh.Comments() != null)
                {
                    Thread.Sleep(400);
                    var settled = ArticlePage.InWindow(root, page.Article.Account);
                    if (settled == null || Unchanged(settled)) continue;
                    if (settled.Article != page.Article || !BrowserTabs.StillSelected(root, view))
                    {
                        refreshed = false;
                        reason = "refresh-target-changed";
                        return null;
                    }
                    return settled;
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
        {
            var crash = CrashRecovery.Check(profile, target, reload: false);
            if (crash != null) return crash;
            page = ManagedTabs.Load()?.ResumeFromProfile(profile, target);
        }
        if (page == null) return new { status = "unreadable" };
        if (page.Article != target) return new { status = "wrong-article" };
        if (request.Operation == "read")
        {
            if (request.Recover) page = CatalogNavigation.RestoreArticle(page);
            if (page.Article != target) return new { status = "wrong-article" };
            var fresh = Reload(page, profile, out bool refreshed, out string reason);
            if (fresh == null)
                return CrashRecovery.Check(profile, target, reload: false) ??
                    new { status = refreshed ? "partial" : "refresh-unconfirmed", reason };
            page = fresh;
        }
        var comments = Load(page);
        if (comments == null) return new { status = "partial" };
        if (request.Operation == "read")
            return new { status = "complete", article = target, rows = comments.Entries().Select(entry => entry.Data), emptyConfirmed = false };
        if (comments.CaptureEntry(request.OccurrenceId) is not { } match)
            return new { status = "unreadable", reason = "comment-capture-ambiguous" };
        var image = AuthorSample.Take(page, match.Source, request.Tesseract ?? "");
        var verified = page.Comments();
        if (verified?.Summary.Folded != 0 || verified.CaptureEntry(request.OccurrenceId) is not { } current ||
            !Automation.Compare(match.Source.Container, current.Source.Container))
            return new { status = "unreadable", reason = "comment-capture-ambiguous" };
        return new { status = "captured", article = target, match.Data.OccurrenceId, originalPng = image.Png,
            body = match.Data.Body, ocrBody = image.Text };
    }
}
