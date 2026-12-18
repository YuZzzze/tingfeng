$ErrorActionPreference = 'Stop'
$cache = Join-Path (Split-Path $PSScriptRoot) 'runtime/build-tools'
New-Item -ItemType Directory -Path $cache -Force | Out-Null
$packages = @(
    @{ Name='node'; Size=37858374; Url='https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip'; Hash='97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' },
    @{ Name='electron'; Size=158580937; Url='https://github.com/electron/electron/releases/download/v45.8.1/electron-v45.8.1-win32-x64.zip'; Hash='79952d052efe63056a11e868b1261585222a2bad42591d92ee90e7c0e10d1178' }
)
foreach ($package in $packages) {
    $archive = Join-Path $cache ($package.Name+'.zip')
    if (!(Test-Path $archive) -or (Get-FileHash $archive).Hash -ne $package.Hash) {
        curl.exe -fsSL --retry 2 --connect-timeout 15 --max-time 180 -o $archive $package.Url
    }
    if (!(Test-Path $archive) -or (Get-FileHash $archive).Hash -ne $package.Hash) {
        $offsets = for ($offset=0; $offset -lt $package.Size; $offset+=4MB) { $offset }
        $offsets | ForEach-Object -Parallel {
            $item = $using:package
            $last = [Math]::Min($_ + 4MB - 1, $item.Size - 1)
            $part = "$using:archive.$_"
            for ($attempt=0; $attempt -lt 4; $attempt++) {
                $length = if (Test-Path $part) { (Get-Item $part).Length } else { 0 }
                if ($length -eq $last - $_ + 1) { return }
                $start = $_ + $length
                curl.exe -fsSL --connect-timeout 12 --max-time 95 --range "$start-$last" -o "$part.tmp" $item.Url
                if ((Test-Path "$part.tmp") -and (Get-Item "$part.tmp").Length -le ($last-$start+1)) {
                    $output = [IO.File]::Open($part,'Append')
                    try { $output.Write([IO.File]::ReadAllBytes("$part.tmp")) } finally { $output.Dispose() }
                    Remove-Item -LiteralPath "$part.tmp"
                }
            }
        } -ThrottleLimit 8
        $output = [IO.File]::Create($archive)
        try { foreach ($offset in $offsets) { $output.Write([IO.File]::ReadAllBytes("$archive.$offset")) } } finally { $output.Dispose() }
        if ((Get-FileHash $archive).Hash -ne $package.Hash) { throw "Invalid archive: $archive" }
        foreach ($offset in $offsets) { Remove-Item -LiteralPath "$archive.$offset" }
    }
    $destination = Join-Path $cache $package.Name
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $destination, $true)
    Write-Output "Verified $($package.Name)"
}
$nsis = Join-Path $cache 'nsis.7z'
$unpack = Join-Path $cache '7zr.exe'
curl.exe -fsSL --retry 2 -o $nsis https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z
curl.exe -fsSL --retry 2 -o $unpack https://github.com/ip7z/7zip/releases/download/26.06/7zr.exe
$digest = [Convert]::ToBase64String([Security.Cryptography.SHA512]::HashData([IO.File]::ReadAllBytes($nsis)))
if ($digest -cne 'VKMiizYdmNdJOWpRGz4trl4lD++BvYP2irAXpMilheUP0pc93iKlWAoP843Vlraj8YG19CVn0j+dCo/hURz9+Q==' -or
    (Get-FileHash $unpack).Hash -ne 'e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc') { throw 'Invalid installer tool' }
& $unpack x $nsis "-o$cache\nsis" -y -bso0
if ($LASTEXITCODE) { throw 'NSIS extraction failed' }
Write-Output 'Verified NSIS'
New-Item -ItemType Directory -Path "$cache\licenses" -Force | Out-Null
$licenses=@{
    tesseract='tesseract-ocr/tesseract/5.5.3/LICENSE'
    tessdata_fast='tesseract-ocr/tessdata_fast/87416418657359cb625c412a48b6e1d6d41c29bd/LICENSE'
    leptonica='DanBloomberg/leptonica/9b56d33c86a1bedd58e4241fb4e6a3311214869d/leptonica-license.txt'
}
foreach($name in $licenses.Keys) {
    $file = "$cache\licenses\$name.txt"
    curl.exe -fsSL --retry 2 -o $file "https://raw.githubusercontent.com/$($licenses[$name])"
    if ($LASTEXITCODE) { throw "License download failed: $name" }
    $expected = if ($name -eq 'leptonica') { '87829abb5bbb00b55a107365da89e9a33f86c4250169e5a1e5588505be7d5806' }
        else { 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30' }
    if ((Get-FileHash -LiteralPath $file).Hash -ne $expected) { throw "License mismatch: $name" }
}
