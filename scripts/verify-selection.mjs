import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { account, articleSelection } from '../src/wechat.ts';

const now = Date.parse('2027-01-04T09:10:00+08:00');
const friday = { account, id: 'friday', publishedAt: Date.parse('2027-01-01T17:30:00+08:00') };
const thursday = { account, id: 'thursday', publishedAt: Date.parse('2026-12-31T22:05:00+08:00') };
const selected = (articles, complete = true) => articleSelection({ complete, articles }, now);
assert.deepEqual(selected([thursday, friday]), { article: friday });
assert.deepEqual(selected([friday, thursday], false), { detail: 'list-incomplete' });
assert.deepEqual(selected([friday, { ...friday, id: 'same-time' }]), { detail: 'multiple-candidates' });
assert.deepEqual(selected([friday, { ...friday, id: 'later', publishedAt: friday.publishedAt + 60_000 }]),
  { article: { ...friday, id: 'later', publishedAt: friday.publishedAt + 60_000 } });
assert.deepEqual(selected([friday, { ...friday, publishedAt: thursday.publishedAt }]), { detail: 'list-format-unconfirmed' });
assert.deepEqual(selected([friday, { ...thursday, publishedAt: now + 1 }]), { detail: 'list-format-unconfirmed' });
assert.deepEqual(selected([]), { detail: 'no-candidates' });

// Supply synthetic UIA rows to the shipping C# list parser and selector.
// The temporary entry point does not start the desktop helper or query UIA.
const directory = mkdtempSync(join(tmpdir(), 'tingfeng-selection-'));
const portableDotnet = fileURLToPath(new URL('../runtime/dotnet-sdk/dotnet.exe', import.meta.url));
const dotnet = existsSync(portableDotnet) ? portableDotnet : 'dotnet';
const desktop = fileURLToPath(new URL('../desktop/', import.meta.url))
  .replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
try {
  const project = join(directory, 'SelectionCheck.csproj');
  const nuget = join(directory, 'NuGet.Config');
  writeFileSync(nuget, '<configuration><packageSources><clear /></packageSources></configuration>');
  writeFileSync(project, `
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0-windows</TargetFramework>
    <OutputType>Exe</OutputType>
    <DisableWinExeOutputInference>true</DisableWinExeOutputInference>
    <UseWPF>true</UseWPF>
    <UseWindowsForms>true</UseWindowsForms>
    <Nullable>enable</Nullable>
    <StartupObject>SelectionCheck</StartupObject>
    <CodePage>65001</CodePage>
  </PropertyGroup>
  <ItemGroup>
    <Compile Include="${desktop}*.cs" />
  </ItemGroup>
</Project>
`);
  writeFileSync(join(directory, 'SelectionCheck.cs'), `
using System;
using System.Windows.Automation;
using Node = ProfileArticles.ListNode;

internal static class SelectionCheck
{
    private static readonly DateTimeOffset Monday = new(2027, 1, 4, 9, 10, 0, TimeSpan.FromHours(8));
    private static Node Tab => new(ControlType.TabItem, "文章", "profile_details__tabs-item active", false);
    private static Node Text(string name, bool offscreen = false) => new(ControlType.Text, name, "", offscreen);
    private static Node Card(string title, bool offscreen = false) => new(ControlType.Button, title, "article-item", offscreen);
    private static (int Index, ProfileArticles.Card Card) Choose(params Node[] rows) =>
        ProfileArticles.Choose(ProfileArticles.ReadList([Tab, .. rows], Monday), null);

    private static void Equal<T>(T actual, T expected) where T : notnull
    {
        if (!actual.Equals(expected)) throw new Exception($"Expected {expected}; got {actual}.");
    }

    private static void Denied(string reason, params Node[] rows)
    {
        try { Choose(rows); }
        catch (InvalidOperationException error) when (error.Message == reason) { return; }
        throw new Exception($"Expected {reason}.");
    }

    private static void Main()
    {
        var friday = new DateOnly(2027, 1, 1);
        var footer = Text("没有更多");
        var loaderBelowViewport = Text("正在加载...", true);
        var normal = Choose(Text("星期五"), Card("周五文 阅读 109"), Text("12月31日"), Card("上周文"), loaderBelowViewport);
        Equal(normal.Card.Published.Day, friday);
        Equal(normal.Card.Title, "周五文");

        // An old card at the top, plus the same title on the old and new cards.
        var pinned = Choose(Text("2026年12月23日"), Card("同题"), Text("星期五"), Card("同题"),
            Text("12月31日"), Card("旧文"), footer);
        Equal(pinned.Index, 4);
        Equal(pinned.Card.Published.Day, friday);
        Denied("list-order-unconfirmed", Text("12月23日"), Card("同题"), Text("星期五"), Card("同题"),
            Text("12月31日"), Card("旧文"), loaderBelowViewport);

        var repeated = Choose(Text("星期五"), Card("同题"), Text("12月31日"), Card("同题"), loaderBelowViewport);
        Equal(repeated.Index, 2);
        var oldPage = new ArticlePage(new Article("account", "old", Monday.AddDays(-4).ToUnixTimeMilliseconds()), "同题", null!);
        Equal(oldPage.Matches(repeated.Card), false);
        var newPage = new ArticlePage(new Article("account", "friday", Monday.AddDays(-3).ToUnixTimeMilliseconds()), "同题", null!);
        Equal(newPage.Matches(repeated.Card), true);

        var timed = Choose(Text("今天 08:01"), Card("上午一"), Text("08:10"), Card("上午二"), Text("昨天"), Card("旧文"));
        Equal(timed.Card.Title, "上午二");
        Equal(timed.Card.Published.Time!.Value, new TimeOnly(8, 10));
        var earlierPage = new ArticlePage(new Article("account", "earlier",
            Monday.AddMinutes(-69).ToUnixTimeMilliseconds()), "上午二", null!);
        Equal(earlierPage.Matches(timed.Card), false);
        Denied("multiple-candidates", Text("今天"), Card("上午一"), Card("上午二"), footer);
        Denied("multiple-candidates", Text("今天 08:10"), Card("上午一"), Card("上午二"), footer);
        Denied("multiple-candidates", Text("今天 08:10"), Card("上午一"), Text("今天"), Card("上午二"), footer);

        Denied("list-loading", Text("星期五"), Card("周五文"), Text("昨天"), Card("昨天文"), Text("正在加载…"));
        Denied("list-load-failed", Text("星期五"), Card("周五文"), Text("加载失败"));
        Denied("list-incomplete", Text("星期五"), Card("周五文"), loaderBelowViewport);
        Denied("list-incomplete", Text("星期五"), Card("周五文"), Text("12月31日"), loaderBelowViewport);
        Denied("list-not-at-top", Text("星期五"), Card("周五文", true), footer);
        Denied("list-format-unconfirmed", Text("无法验证的日期"), Card("周五文"), footer);
        Denied("no-candidates", footer);
        Equal(Choose(Text("星期五"), Card("唯一文"), footer).Card.Published.Day, friday);

        // The displayed occurrence order does not distinguish two identical
        // author messages. A different message or reply remains eligible.
        (bool Reply, string? Body)[] comments =
            [(false, "同    文"), (false, "同文"), (true, "同文"), (false, "另文"), (false, null)];
        Equal(ArticleComments.UniqueAuthorBody(comments, false, "同文"), false);
        Equal(ArticleComments.UniqueAuthorBody(comments, true, "同文"), true);
        Equal(ArticleComments.UniqueAuthorBody(comments, false, "另文"), true);
        Equal(ArticleComments.UniqueAuthorBody(comments, false, "缺失"), false);
        Equal(ArticleComments.UniqueAuthorBody([(false, "é"), (false, "e\u0301")], false, "é"), false);
        Console.WriteLine("Selection and duplicate comment capture checks passed.");
    }
}
`);
  const env = { ...process.env, DOTNET_CLI_HOME: directory, DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1' };
  for (const args of [
    ['build', project, '-c', 'Release', '--configfile', nuget, '--nologo', '-p:NuGetAudit=false'],
    [join(directory, 'bin', 'Release', 'net10.0-windows', 'SelectionCheck.dll')],
  ]) {
    const result = spawnSync(dotnet, args, { cwd: directory, env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    if (args[0] !== 'build') process.stdout.write(result.stdout);
  }
} finally {
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
