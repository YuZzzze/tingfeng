$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$output = Join-Path $root 'release'
$sevenZip = (Get-Command 7z.exe -CommandType Application | Select-Object -First 1).Source
$version = (Get-Content -LiteralPath "$root/package.json" -Raw | ConvertFrom-Json).version
$modules = @(Get-Content -LiteralPath "$root/packaging/SourceFiles.txt" -Encoding utf8 | Where-Object { $_ -like 'src/*.ts' })
$sums = Get-Content -LiteralPath "$output/SHA256SUMS.txt"
if ($sums.Count -ne 2) { throw 'Expected two SHA-256 entries' }
foreach ($edition in 'Standard','Lite') {
    $name = "TingFeng-$version-$edition-win-x64-Setup.exe"
    $file = Join-Path $output $name
    $hash = (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()
    if ($sums -cnotcontains "$hash  $name") { throw "Incorrect SHA-256 for $name" }
    & $sevenZip t -bso0 -bsp0 $file
    if ($LASTEXITCODE) { throw "Corrupt installer: $name" }
    # -ba excludes the archive header. Its absolute Path is not an installer entry.
    $entries = @(& $sevenZip l -slt -ba $file | Where-Object { $_ -like 'Path = *' } | ForEach-Object { $_.Substring(7).Replace('\','/') })
    if ($LASTEXITCODE -or !$entries.Count) { throw "Cannot read installer: $name" }
    if ($entries -match '(^|/)(\.git|\.env[^/]*|private|runtime|node_modules|config\.local\..*|state\.json|.*\.(sqlite.*|dpapi|pem|key|log|jsonl))($|/)') {
        throw "Unexpected private files: $name"
    }
    if (Compare-Object $modules @($entries | Where-Object { $_ -like 'src/*.ts' }) -CaseSensitive) {
        throw "Unexpected runtime modules: $name"
    }
    if ($entries -match '^tools/ocr/.*\.dll$') { throw "Unexpected OCR DLL in $name" }
    $required = @('LICENSE','THIRD_PARTY_NOTICES.md','Open-Web.cmd','tingfeng.cmd','panel/dist/index.html',
        'panel/dist/third-party-licenses.md','tools/node.exe','tools/dotnet/dotnet.exe',
        'tools/dotnet/LICENSE.txt','tools/dotnet/ThirdPartyNotices.txt',
        'licenses/Node.txt','licenses/NSIS.txt','licenses/DotNet-WindowsDesktop.txt',
        'licenses/DotNet-WPF-ThirdPartyNotices.txt','licenses/DotNet-WinForms-ThirdPartyNotices.txt',
        'licenses/ocr/tesseract.txt','licenses/ocr/leptonica.txt','licenses/ocr/libpng.txt','licenses/ocr/zlib.txt',
        'licenses/ocr/llvm-mingw.txt','licenses/ocr/tessdata_fast.txt',
        'desktop/bin/Release/net10.0-windows/WechatDesktop.exe','tools/ocr/tesseract.exe',
        'tools/ocr/tessdata/chi_sim.traineddata','tools/ocr/tessdata/eng.traineddata','assets/qq-test.png')
    $client = @('client/TingFeng.exe','client/ffmpeg.dll','client/LICENSE','client/LICENSES.chromium.html',
        'licenses/Electron-FFmpeg-source.tar.gz')
    if ($edition -eq 'Standard') { $required += $client }
    elseif ($entries | Where-Object { $_ -like 'client/*' -or $_ -in $client }) { throw "Unexpected desktop client content in $name" }
    foreach ($entry in $required) {
        if ($entries -notcontains $entry) { throw "Missing $entry in $name" }
    }
    Write-Output "Verified $name ($hash)"
}
