$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$output = Join-Path $root 'release'
$sevenZip = (Get-Command 7z.exe -CommandType Application).Source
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
    $entries = @(& $sevenZip l -slt $file | Where-Object { $_ -like 'Path = *' } | ForEach-Object { $_.Substring(7).Replace('\','/') })
    if ($LASTEXITCODE -or !$entries.Count) { throw "Cannot read installer: $name" }
    if ($entries -match '(^|/)(\.git|\.env[^/]*|private|runtime|node_modules|config\.local\..*|state\.json|.*\.(sqlite.*|dpapi|pem|key|log|jsonl))($|/)') {
        throw "Unexpected private files: $name"
    }
    if (Compare-Object $modules @($entries | Where-Object { $_ -like 'src/*.ts' }) -CaseSensitive) {
        throw "Unexpected runtime modules: $name"
    }
    $required = @('Open-Web.cmd','tingfeng.cmd','panel/dist/index.html','tools/node.exe','tools/dotnet/dotnet.exe',
        'desktop/bin/Release/net10.0-windows/WechatDesktop.exe','tools/ocr/tesseract.exe',
        'tools/ocr/tessdata/chi_sim.traineddata','tools/ocr/tessdata/eng.traineddata','assets/qq-test.png')
    foreach ($entry in $required) {
        if ($entries -notcontains $entry) { throw "Missing $entry in $name" }
    }
    if (($entries -contains 'client/TingFeng.exe') -ne ($edition -eq 'Standard')) { throw "Wrong edition: $name" }
    Write-Output "Verified $name ($hash)"
}
