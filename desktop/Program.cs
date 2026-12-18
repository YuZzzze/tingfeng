using System;
using System.Text;
using System.Text.Json;
using System.Threading;

internal static class Program
{
    [MTAThread]
    private static void Main()
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        try
        {
            var request = JsonSerializer.Deserialize<Request>(Console.In.ReadToEnd(), options)
                ?? throw new InvalidOperationException();
            Window.InitializeDpi();
            bool navigating = request.Operation is "prepare" or "list" or "open-catalog" or "sample-article" or "sample-capture" or "read" or "capture" or "refresh";
            using var navigation = new Mutex(false, @"Local\WechatCommentCloud.Navigation");
            if (navigating)
            {
                try
                {
                    if (!navigation.WaitOne(0)) throw new InvalidOperationException("navigation-in-progress");
                }
                catch (AbandonedMutexException) { }
            }
            try { Execute(request, options); }
            finally { if (navigating) navigation.ReleaseMutex(); }
        }
        catch (InvalidOperationException error) when (error.Message is "multiple-candidates" or "navigation-in-progress")
        {
            Console.Write(JsonSerializer.Serialize(new { status = error.Message }, options));
        }
        catch (Exception)
        {
            Console.Write("{\"status\":\"unreadable\"}");
        }
    }

    private static void Execute(Request request, JsonSerializerOptions options)
    {
        if (request.Profile?.Standalone == true && request.Operation is "read" or "capture" or "refresh")
        {
            Console.Write(JsonSerializer.Serialize(LiveArticle.Execute(request), options));
            return;
        }
        if (request.Operation == "sample-capture")
        {
            var page = ProfileArticles.Prepare(request);
            var originalPng = AuthorSample.Take(page, request.Tesseract ?? "");
            Console.Write(JsonSerializer.Serialize(new { status = "verified", page.Article, page.Title, originalPng }, options));
            return;
        }
        if (request.Operation == "list" && request.Profile?.Standalone == true)
        {
            var selected = ProfileArticles.Prepare(request);
            Console.Write(JsonSerializer.Serialize(new { complete = true, articles = new[] { selected.Article } }, options));
            return;
        }
        if (request.Operation is "prepare" or "article-status" or "sample-article")
        {
            var page = request.Operation == "article-status" ? ArticlePage.Find(request.Account, request.Profile) : ProfileArticles.Prepare(request);
            if (page == null) throw new InvalidOperationException("no-article");
            var comments = page.Comments();
            if (request.Operation != "article-status" && comments == null)
            {
                Thread.Sleep(750);
                comments = page.Comments();
            }
            Console.Write(JsonSerializer.Serialize(new { status = "verified", page.Article, page.Title,
                comments = comments?.Summary, authorDigest = comments?.AuthorDigest() }, options));
            return;
        }
        if (request.Operation == "open-catalog")
        {
            var path = CatalogNavigation.Open(request.Account, request.Tesseract, request.Profile);
            Console.Write(JsonSerializer.Serialize(new { status = "standalone", path }, options));
            return;
        }
        var window = new Window(request.Profile ?? throw new InvalidOperationException());
        var result = new Reader(window).Execute(request);
        window.EnsureActive();
        Console.Write(JsonSerializer.Serialize(result, options));
    }
}
