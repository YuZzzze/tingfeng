import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const root = dirname(import.meta.dirname);
const localDotnet = join(root, 'runtime', 'dotnet-sdk', 'dotnet.exe');
const dotnet = existsSync(localDotnet) ? localDotnet : 'dotnet';
const suppliedHelper = process.argv[2] && resolve(process.argv[2]);
if (suppliedHelper) assert(existsSync(suppliedHelper), `Desktop helper build not found: ${suppliedHelper}`);

const temp = mkdtempSync(join(tmpdir(), 'tingfeng-desktop-'));
const probeProject = join(temp, 'DesktopProbe.csproj');
const nuget = join(temp, 'NuGet.Config');

function runDotnet(...args) {
  execFileSync(dotnet, args, {
    cwd: temp,
    windowsHide: true,
    stdio: 'inherit',
    timeout: 120_000,
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', WCC_RUNTIME_DIR: temp },
  });
}

try {
  writeFileSync(nuget, '<configuration><packageSources><clear /></packageSources></configuration>');
  let helper = suppliedHelper;
  if (!helper) {
    const desktop = join(temp, 'desktop');
    const output = join(temp, 'desktop-release');
    cpSync(join(root, 'desktop'), desktop, {
      recursive: true,
      filter: path => !['bin', 'obj'].includes(basename(path)),
    });
    runDotnet('build', join(desktop, 'WechatDesktop.csproj'), '-c', 'Release', '-o', output);
    helper = join(output, 'WechatDesktop.dll');
  }

  writeFileSync(probeProject, `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0-windows</TargetFramework>
    <OutputType>Exe</OutputType>
    <UseWindowsForms>true</UseWindowsForms>
    <UseWPF>true</UseWPF>
    <EnableDefaultCompileItems>false</EnableDefaultCompileItems>
  </PropertyGroup>
  <ItemGroup><Compile Include="DesktopProbe.cs" /></ItemGroup>
</Project>`);
  writeFileSync(join(temp, 'DesktopProbe.cs'), String.raw`
using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using System.Windows.Automation;

var desktop = Assembly.LoadFrom(args[0]);
const BindingFlags methods = BindingFlags.Static | BindingFlags.NonPublic;
var program = desktop.GetType("Program");
var prepare = program.GetMethod("PrepareWithDiagnostics", methods);
var stage = program.GetMethod("SelectionStage", methods);
var failure = program.GetMethod("WriteFailure", methods);
var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
var record = Path.Combine(Environment.GetEnvironmentVariable("WCC_RUNTIME_DIR"), "last-prepare.json");

void Require(bool condition, string scenario)
{
    if (!condition) throw new Exception(scenario);
}

string Capture(Action action)
{
    var stdout = Console.Out;
    using var writer = new StringWriter();
    Console.SetOut(writer);
    try { action(); }
    finally { Console.SetOut(stdout); }
    return writer.ToString();
}

void CheckRecord(string expected)
{
    using var json = JsonDocument.Parse(File.ReadAllText(record));
    var root = json.RootElement;
    Require(root.GetProperty("stage").GetString() == "article-list" &&
        root.GetProperty("result").GetString() == expected &&
        root.GetProperty("at").TryGetDateTimeOffset(out _) &&
        root.EnumerateObject().Count() == 3, $"Invalid prepare record for {expected}");
}

void CheckOutput(string output, string status, string reason)
{
    using var json = JsonDocument.Parse(output);
    Require(json.RootElement.GetProperty("status").GetString() == status &&
        json.RootElement.GetProperty("reason").GetString() == reason &&
        json.RootElement.EnumerateObject().Count() == 2, $"Invalid response for {reason}");
}

void Prepare(Action action)
{
    prepare.Invoke(null, new object[] { (Action)(() =>
    {
        stage.Invoke(null, new object[] { "article-list", "running" });
        CheckRecord("running");
        action();
    }), options });
}

foreach (var (error, status, reason, result) in new (Exception, string, string, string)[]
{
    (new InvalidOperationException("list-changing"), "unreadable", "list-changing", "list-changing"),
    (new InvalidOperationException("multiple-candidates"), "multiple-candidates", "multiple-candidates", "multiple-candidates"),
    (new InvalidOperationException(new string('a', 64)), "unreadable", new string('a', 64), new string('a', 64)),
    (new InvalidOperationException(new string('a', 65)), "unreadable", "control-not-confirmed", "failed"),
    (new InvalidOperationException("list-changing\n"), "unreadable", "control-not-confirmed", "failed"),
    (new ElementNotAvailableException(), "unreadable", "element-unavailable", "failed"),
    (new Exception("unverified-search-panel"), "unreadable", "desktop-failed", "failed"),
})
{
    CheckOutput(Capture(() => Prepare(() => throw error)), status, reason);
    CheckRecord(result);
}
Require(Capture(() => Prepare(() => { })) == "", "Prepare success unexpectedly wrote failure output");
CheckRecord("verified");
CheckOutput(Capture(() => failure.Invoke(null, new object[] {
    new InvalidOperationException("navigation-in-progress"), options
})), "navigation-in-progress", "navigation-in-progress");
CheckRecord("verified");

var author = desktop.GetType("AuthorSample");
var verify = author.GetMethod("Verify", methods);
var row = desktop.GetType("ArticleComments+Row");
var account = (string)desktop.GetType("CatalogNavigation").GetField("Account",
    BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static).GetRawConstantValue();
string time = "10:20";
string header = account + " 作者 " + time;
var avatar = new Rectangle(2, 2, 30, 30);
using var picture = new Bitmap(420, 68);
using (var g = Graphics.FromImage(picture)) g.Clear(Color.White);

void Sample(string scenario, bool reply, string expected, string error,
    params (string Mode, int Width, string Text)[] steps)
{
    int next = 0;
    Func<Bitmap, string, string> read = (crop, mode) =>
    {
        Require(next < steps.Length, $"{scenario}: unexpected OCR call");
        var step = steps[next++];
        Require(mode == step.Mode && crop.Width == step.Width, $"{scenario}: unexpected OCR crop {mode}/{crop.Width}");
        return string.Join("\r\n", step.Text.Split(' ', StringSplitOptions.RemoveEmptyEntries)
            .Select(word => "5\t1\t1\t1\t1\t1\t0\t0\t10\t10\t99\t" + word));
    };
    var sample = Activator.CreateInstance(row, new object[] { null, null, "", reply, expected, time });
    try
    {
        var (png, ocr) = ((byte[], string))verify.Invoke(null, new object[] { picture, avatar, sample, read });
        Require(error == null && ocr == expected, $"{scenario}: unexpected acceptance or OCR text");
        using var stream = new MemoryStream(png);
        using var original = new Bitmap(stream);
        Require(original.RawFormat.Guid == System.Drawing.Imaging.ImageFormat.Png.Guid &&
            original.Height == picture.Height &&
            original.Width == (reply ? picture.Width : avatar.Right + 2 + avatar.Height * 7) &&
            original.GetPixel(148, 44) == picture.GetPixel(148, 44), $"{scenario}: original crop changed");
    }
    catch (TargetInvocationException rejected) when (rejected.InnerException is InvalidOperationException)
    {
        Require(rejected.InnerException.Message == error, $"{scenario}: {rejected.InnerException.Message}");
    }
    Require(next == steps.Length, $"{scenario}: expected OCR calls did not run");
}

Sample("plain short comment", false, "正文", null, ("6", 420, header), ("8", 132, "正 文"));
Sample("reply with long nickname and fullwidth separator", true, "正文", null,
    ("6", 560, header), ("6", 772, "回复 很长很长很长很长很长的昵称 ： 正 文"));
Sample("reply body itself starts with reply", true, "回复甲:正文", null,
    ("6", 560, header), ("6", 772, "回复 甲 : 正 文"));
Sample("unexpected extra reply text", true, "正文", "sample-body-mismatch",
    ("6", 560, header), ("6", 772, "回复 甲 : 正 文 后缀"));
Sample("prefix on a non-reply", false, "这是超过十个字用于验证的正文", "sample-body-mismatch",
    ("6", 420, header), ("6", 772, "回复 甲 : 这是超过十个字用于验证的正文"));
Sample("wrong time", true, "正文", "sample-header-mismatch", ("6", 560, account + " 作者 10:21"));
Sample("yesterday same clock", true, "正文", "sample-header-mismatch", ("6", 560, account + " 作者 昨天 10:20"));
time = "1分钟前";
Sample("time substring collision", true, "正文", "sample-header-mismatch", ("6", 560, account + " 作者 11分钟前"));
time = "10:20";

using (var g = Graphics.FromImage(picture))
using (var blue = new SolidBrush(Color.FromArgb(80, 115, 190)))
{
    g.FillRectangle(blue, 128, 48, 15, 18);
    g.FillRectangle(blue, 146, 42, 10, 10);
}
Sample("inline blue marker and reply prefix", true, "链接正文", null,
    ("6", 560, header), ("6", 772, "回复 甲 : 链接 ^ 正文"),
    ("7", 222, "回复 甲 : 链接"), ("7", 526, "正文"));
Sample("segmented OCR loses trailing text", true, "链接正文", "sample-body-mismatch",
    ("6", 560, header), ("6", 772, "回复 甲 : 链接 ^ 正文 后缀"),
    ("7", 222, "回复 甲 : 链接 正文"), ("7", 526, ""));

Console.WriteLine("桌面离线检查通过。覆盖选文阶段失败码、OCR 回复前缀、蓝标分段和 PNG 原图。");
`);
  runDotnet('run', '--project', probeProject, '-c', 'Release', '--', helper);
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
