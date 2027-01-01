using System;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;

internal static class Program
{
    // One request per helper process. Keep only the most recent manual selection,
    // including the stage that was running if the parent timed out.
    private static string? selectionStage;

    internal static void SelectionStage(string stage, string result = "running")
    {
        if (selectionStage == null) return;
        selectionStage = stage;
        var directory = Environment.GetEnvironmentVariable("WCC_RUNTIME_DIR");
        if (string.IsNullOrEmpty(directory) || !Path.IsPathFullyQualified(directory)) return;
        try
        {
            var record = new { at = DateTimeOffset.UtcNow, stage, result };
            File.WriteAllText(Path.Combine(directory, "last-prepare.json"), JsonSerializer.Serialize(record));
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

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
            try
            {
                if (request.Operation == "prepare") PrepareWithDiagnostics(() => Execute(request, options), options);
                else Execute(request, options);
            }
            finally { if (navigating) navigation.ReleaseMutex(); }
        }
        catch (Exception error) { WriteFailure(error, options); }
    }

    private static void PrepareWithDiagnostics(Action prepare, JsonSerializerOptions options)
    {
        selectionStage = "profile";
        try
        {
            prepare();
            SelectionStage(selectionStage, "verified");
        }
        catch (Exception error) { WriteFailure(error, options); }
        finally { selectionStage = null; }
    }

    private static void WriteFailure(Exception error, JsonSerializerOptions options)
    {
        var code = error is InvalidOperationException && Regex.IsMatch(error.Message, @"\A[a-z0-9-]{1,64}\z")
            ? error.Message : null;
        if (selectionStage != null) SelectionStage(selectionStage, code ?? "failed");
        var status = code is "multiple-candidates" or "navigation-in-progress" ? code : "unreadable";
        var reason = code ?? (error switch
        {
            System.Windows.Automation.ElementNotAvailableException => "element-unavailable",
            System.Runtime.InteropServices.COMException => "automation-failed",
            InvalidOperationException => "control-not-confirmed",
            _ => "desktop-failed"
        });
        Console.Write(JsonSerializer.Serialize(new { status, reason }, options));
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
            SelectionStage("comments");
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
            var path = CatalogNavigation.Open(request.Account, request.Tesseract, request.Profile).Path;
            Console.Write(JsonSerializer.Serialize(new { status = "standalone", path }, options));
            return;
        }
        var window = new Window(request.Profile ?? throw new InvalidOperationException());
        var result = new Reader(window).Execute(request);
        window.EnsureActive();
        Console.Write(JsonSerializer.Serialize(result, options));
    }
}
