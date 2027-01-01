param([string]$Destination = (Join-Path (Split-Path $PSScriptRoot) 'runtime/distribution-tools'))
$ErrorActionPreference = 'Stop'
$cache = Join-Path (Split-Path $PSScriptRoot) 'runtime/downloads'
New-Item -ItemType Directory -Force -Path $cache | Out-Null

function Get-VerifiedFile([string]$Name, [string]$Uri, [string]$Hash) {
    $path = Join-Path $cache $Name
    $algorithm = if ($Hash.Length -eq 128) { 'SHA512' } else { 'SHA256' }
    if (!(Test-Path -LiteralPath $path) -or (Get-FileHash -LiteralPath $path -Algorithm $algorithm).Hash -ne $Hash) {
        curl.exe -fsSL --retry 3 --connect-timeout 15 --max-time 240 -o $path $Uri
        if ($LASTEXITCODE -or (Get-FileHash -LiteralPath $path -Algorithm $algorithm).Hash -ne $Hash) {
            throw "Download or hash verification failed: $Name"
        }
    }
    return $path
}

$runtime = Get-VerifiedFile 'dotnet-runtime-10.0.16.zip' `
    'https://builds.dotnet.microsoft.com/dotnet/Runtime/10.0.16/dotnet-runtime-10.0.16-win-x64.zip' `
    '49d59abed15d08c1369a9b8b4441dc472ef95a915d38c0c1090d0b2d6b5fa9e430cf4e6a410629afeab54dac4b3b0d102ebcdc07ae3930f5954dcf8fe0c30858'
$desktop = Get-VerifiedFile 'windowsdesktop-10.0.16.zip' `
    'https://builds.dotnet.microsoft.com/dotnet/WindowsDesktop/10.0.16/windowsdesktop-runtime-10.0.16-win-x64.zip' `
    '081637c3a6da892d79d44b7590bbfb5d773788999b91b56dc3a944bc292f5c52a158861b3d71f685037702604aec89e48b2d938407d44b582eb80513de361a76'
$models = @{
    chi_sim = 'a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730'
    eng = '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2'
}
$base = 'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/87416418657359cb625c412a48b6e1d6d41c29bd'
$ocr = Join-Path $Destination 'ocr'
if (Get-ChildItem -LiteralPath $ocr -Filter '*.dll' -File -ErrorAction SilentlyContinue) {
    throw 'Choose a clean distribution tools directory. This directory contains DLLs from the previous OCR build.'
}
& "$PSScriptRoot/Build-Ocr.ps1" -Destination $Destination
New-Item -ItemType Directory -Force -Path "$ocr/tessdata" | Out-Null
foreach ($language in $models.Keys) {
    $file = Get-VerifiedFile "$language.traineddata" "$base/$language.traineddata" $models[$language]
    Copy-Item -LiteralPath $file -Destination "$ocr/tessdata"
}
$modelLicense = Get-VerifiedFile 'tessdata_fast-LICENSE.txt' "$base/LICENSE" `
    'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
Copy-Item -LiteralPath $modelLicense -Destination "$ocr/licenses/tessdata_fast.txt"
[IO.Compression.ZipFile]::ExtractToDirectory($runtime, (Join-Path $Destination 'dotnet'), $true)
[IO.Compression.ZipFile]::ExtractToDirectory($desktop, (Join-Path $Destination 'dotnet'), $true)
$languages = & "$ocr/tesseract.exe" --tessdata-dir "$ocr/tessdata" --list-langs
if ($LASTEXITCODE -or 'chi_sim' -notin $languages -or 'eng' -notin $languages) { throw 'Missing OCR languages' }
# Exercise the same PNG stdin and default sibling model lookup as the capture helper.
Add-Type -AssemblyName System.Drawing
$bitmap = [Drawing.Bitmap]::new(300, 100)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$font = [Drawing.Font]::new('Arial', 54, [Drawing.FontStyle]::Bold, [Drawing.GraphicsUnit]::Pixel)
$png = [IO.MemoryStream]::new()
try {
    $graphics.Clear([Drawing.Color]::White)
    $graphics.DrawString('12345', $font, [Drawing.Brushes]::Black, 30, 12)
    $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
    $sample = [Convert]::ToBase64String($png.ToArray())
} finally {
    $graphics.Dispose()
    $bitmap.Dispose()
    $font.Dispose()
    $png.Dispose()
}
@'
const { spawnSync } = require('node:child_process');
const [, , exe, png] = process.argv;
delete process.env.TESSDATA_PREFIX;
for (const language of ['chi_sim', 'chi_sim+eng']) {
    const args = ['stdin', 'stdout', '-l', language, '--psm', '6'];
    if (language === 'chi_sim') args.push('-c', 'tessedit_create_tsv=1');
    const result = spawnSync(exe, args, { input: Buffer.from(png, 'base64'), encoding: 'utf8', timeout: 8000 });
    const expected = language === 'chi_sim' ? /^5\t(?:[^\t]+\t){10}12345\r?$/m : /^12345\s*$/;
    if (result.status !== 0 || result.stderr || !expected.test(result.stdout)) {
        throw new Error('OCR smoke test failed: ' + language + ' ' + (result.stderr || result.stdout || result.error));
    }
}
'@ | node - "$ocr/tesseract.exe" $sample
if ($LASTEXITCODE) { throw 'Cannot recognize PNG using the bundled models' }
$frameworks = & "$Destination/dotnet/dotnet.exe" --list-runtimes
if ($LASTEXITCODE -or !($frameworks -match '^Microsoft.WindowsDesktop.App 10\.0\.16 ') -or
    !($frameworks -match '^Microsoft.NETCore.App 10\.0\.16 ')) { throw 'Incomplete .NET desktop runtime' }
Write-Output 'Verified Windows Desktop runtime and both OCR languages.'
