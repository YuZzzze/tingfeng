param([switch]$SkipWebBuild,[switch]$StageOnly,[string]$ToolsRoot = (Join-Path (Split-Path $PSScriptRoot) 'runtime/distribution-tools'))
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
Set-Location -LiteralPath $root
$build=Join-Path $root 'runtime/build-tools'
$output=Join-Path $root 'release'
$version=(Get-Content package.json -Raw | ConvertFrom-Json).version
$modules = @(Get-Content -LiteralPath 'packaging/SourceFiles.txt' -Encoding utf8 | Where-Object { $_ -cmatch '^src/[a-z0-9-]+\.ts$' })
if (!$modules.Count) { throw 'Missing runtime module list' }
$ocr = Join-Path $ToolsRoot 'ocr'
$ocrLicenses = 'tesseract.txt','leptonica.txt','libpng.txt','zlib.txt','llvm-mingw.txt','tessdata_fast.txt'
$runtimeInputs = @('ocr/tesseract.exe','ocr/tessdata/chi_sim.traineddata','ocr/tessdata/eng.traineddata',
    'dotnet/dotnet.exe','dotnet/LICENSE.txt','dotnet/ThirdPartyNotices.txt') + @($ocrLicenses | ForEach-Object { "ocr/licenses/$_" })
if (Get-ChildItem -LiteralPath $ocr -Filter '*.dll' -File -ErrorAction SilentlyContinue) {
    throw 'The tools directory contains OCR DLLs. Supply a clean distribution tools directory from Get-DistributionTools.ps1.'
}
foreach ($inputFile in $runtimeInputs) {
    if (!(Test-Path -LiteralPath (Join-Path $ToolsRoot $inputFile) -PathType Leaf)) {
        throw "Missing $inputFile. Run Get-DistributionTools.ps1 against the distribution tools directory."
    }
}
$desktopLicenses = 'DotNet-WindowsDesktop.txt','DotNet-WPF-ThirdPartyNotices.txt','DotNet-WinForms-ThirdPartyNotices.txt'
$ffmpegSource = 'Electron-FFmpeg-source.tar.gz'
$buildInputs = @('nsis/makensis.exe','nsis/COPYING','node/node-v24.24.0-win-x64/LICENSE',
    'electron/LICENSE','electron/LICENSES.chromium.html',"licenses/$ffmpegSource") + @($desktopLicenses | ForEach-Object { "licenses/$_" })
if ($buildInputs | Where-Object { !(Test-Path -LiteralPath (Join-Path $build $_) -PathType Leaf) }) {
    & "$PSScriptRoot\Get-BuildTools.ps1"
}
if (!$SkipWebBuild) {
    pnpm.cmd --dir panel run build
    if ($LASTEXITCODE) { throw 'Panel build failed' }
}
$framework='desktop\bin\Release\net10.0-windows'
if (!(Test-Path "$framework\WechatDesktop.exe")) { throw 'Run dotnet build desktop/WechatDesktop.csproj -c Release first' }
& "$PSScriptRoot\New-AppIcons.ps1" -Destination "$build\assets"
$pwsh = (Get-Command pwsh.exe -CommandType Application | Select-Object -First 1).Source
& $pwsh -NoProfile -NonInteractive -File "$PSScriptRoot\New-QQSample.ps1" -Template > "$build\assets\qq-test.png"
if ($LASTEXITCODE) { throw 'Cannot render test card' }
$stages=Join-Path $root ('runtime/package-'+[guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $stages,$output -Force | Out-Null
Write-Output "Stage: $stages"
$artifacts=@()
foreach ($edition in @('Lite','Standard')) {
    $stage=Join-Path $stages $edition
    $label=if($edition -eq 'Lite'){'轻量版'}else{'标准版'}
    $entry=if($edition -eq 'Lite'){'Open-Web.cmd'}else{'client\TingFeng.exe'}
    foreach ($subdirectory in @('tools','tools\ocr','tools\ocr\tessdata','src','ops','panel','licenses\ocr',$framework)) {
        New-Item -Path (Join-Path $stage $subdirectory) -ItemType Directory -Force | Out-Null
    }
    Copy-Item -LiteralPath "$build\assets" -Destination $stage -Recurse
    Copy-Item -LiteralPath 'LICENSE','THIRD_PARTY_NOTICES.md' -Destination $stage
    Copy-Item -LiteralPath package.json,packaging/tingfeng.cmd,packaging/Open-Web.cmd,packaging/使用说明.txt -Destination $stage
    Copy-Item -LiteralPath $modules -Destination "$stage\src"
    Copy-Item -LiteralPath 'ops/New-QQSample.ps1' -Destination "$stage\ops"
    Copy-Item -LiteralPath 'panel/dist' -Destination "$stage\panel" -Recurse
    Copy-Item -LiteralPath "$build\node\node-v24.24.0-win-x64\node.exe" -Destination "$stage\tools"
    Copy-Item -LiteralPath "$build\node\node-v24.24.0-win-x64\LICENSE" -Destination "$stage\licenses\Node.txt"
    Copy-Item -LiteralPath "$build\nsis\COPYING" -Destination "$stage\licenses\NSIS.txt"
    Copy-Item -LiteralPath ($desktopLicenses | ForEach-Object { "$build\licenses\$_" }) -Destination "$stage\licenses"
    foreach($name in 'WechatDesktop.exe','WechatDesktop.dll','WechatDesktop.runtimeconfig.json','WechatDesktop.deps.json'){
        Copy-Item -LiteralPath "$framework\$name" -Destination "$stage\$framework"
    }
    Copy-Item -LiteralPath "$ToolsRoot\dotnet" -Destination "$stage\tools" -Recurse
    Copy-Item -LiteralPath "$ocr\tesseract.exe" -Destination "$stage\tools\ocr"
    Copy-Item -LiteralPath "$ocr\tessdata\chi_sim.traineddata","$ocr\tessdata\eng.traineddata" -Destination "$stage\tools\ocr\tessdata"
    Copy-Item -LiteralPath ($ocrLicenses | ForEach-Object { "$ocr\licenses\$_" }) -Destination "$stage\licenses\ocr"
    if ($edition -eq 'Standard') {
        $client=Join-Path $stage 'client'
        New-Item -ItemType Directory -Path "$client\locales","$client\resources\app" -Force | Out-Null
        Get-ChildItem "$build\electron" -File | Where-Object Name -ne 'electron.exe' | Copy-Item -Destination $client
        Copy-Item -LiteralPath "$build\electron\electron.exe" -Destination "$client\TingFeng.exe"
        foreach($locale in 'en-US','zh-CN','zh-TW'){ Copy-Item -LiteralPath "$build\electron\locales\$locale.pak" -Destination "$client\locales" }
        Copy-Item -LiteralPath 'client/main.cjs','client/package.json' -Destination "$client\resources\app"
        Copy-Item -LiteralPath "$build\licenses\$ffmpegSource" -Destination "$stage\licenses"
    }
    $inventory=Get-ChildItem -LiteralPath $stage -Recurse -Force
    foreach($file in $inventory){
        $relative=[IO.Path]::GetRelativePath($stage,$file.FullName)
        if (($file.PSIsContainer -and $file.Name.StartsWith('.')) -or
            ($file.Extension -eq '.md' -and $relative -notin @('THIRD_PARTY_NOTICES.md','panel\dist\third-party-licenses.md')) -or
            $relative -match '(^|\\)(\.env(?:\..*)?|private|runtime|node_modules|config\.local[^\\]*|state\.json|.*\.(sqlite.*|dpapi|pem|key|log|jsonl))($|\\)' -or
            ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Rejected package file $relative" }
    }
    if ($StageOnly){continue}
    $uninstall=Join-Path $stages "$edition-uninstall.nsh"
    $lines=foreach($file in ($inventory|Sort-Object { $_.FullName.Length } -Descending)){
        $relative=[IO.Path]::GetRelativePath($stage,$file.FullName)
        $verb=if($file.PSIsContainer){'RMDir'}else{'Delete'}
        $verb+' "$INSTDIR\'+$relative+'"'
    }
    [IO.File]::WriteAllLines($uninstall,[string[]]$lines,[Text.Encoding]::UTF8)
    $installer=Join-Path $output "TingFeng-$version-$edition-win-x64-Setup.exe"
    & "$build\nsis\makensis.exe" /V2 /INPUTCHARSET UTF8 "/DLABEL=$label" "/DVERSION=$version" "/DOUTPUT=$installer" "/DSTAGE=$stage" "/DEDITION=$edition" "/DENTRY=$entry" "/DUNINSTALL_FILES=$uninstall" "$root\packaging\Installer.nsi"
    if ($LASTEXITCODE -ne 0 -or !(Test-Path $installer)){throw 'Installer build failed'}
    $artifacts += $installer
    Write-Output "$edition installer created."
}
if (!$StageOnly) {
    $checksums=foreach ($artifact in $artifacts){(Get-FileHash $artifact).Hash.ToLowerInvariant()+'  '+[IO.Path]::GetFileName($artifact)}
    [IO.File]::WriteAllLines("$output\SHA256SUMS.txt",[string[]]$checksums)
}
