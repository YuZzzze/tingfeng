$ErrorActionPreference = 'Stop'
$cache = Join-Path (Split-Path $PSScriptRoot) 'runtime/build-tools'
$cache = (New-Item -ItemType Directory -Path $cache -Force).FullName

function Get-VerifiedFile([string]$Path, [string]$Url, [string]$Hash) {
    $algorithm = if ($Hash.Length -eq 128) { 'SHA512' } else { 'SHA256' }
    if (!(Test-Path -LiteralPath $Path -PathType Leaf) -or (Get-FileHash -LiteralPath $Path -Algorithm $algorithm).Hash -ne $Hash) {
        curl.exe -fsSL --retry 2 --connect-timeout 15 --max-time 180 -o $Path $Url
        if ($LASTEXITCODE -or (Get-FileHash -LiteralPath $Path -Algorithm $algorithm).Hash -ne $Hash) {
            throw "Download or hash verification failed: $Path"
        }
    }
    return $Path
}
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
$nsisHash = [Convert]::ToHexString([Convert]::FromBase64String('VKMiizYdmNdJOWpRGz4trl4lD++BvYP2irAXpMilheUP0pc93iKlWAoP843Vlraj8YG19CVn0j+dCo/hURz9+Q=='))
$nsis = Get-VerifiedFile (Join-Path $cache 'nsis.7z') `
    'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z' $nsisHash
$unpack = Get-VerifiedFile (Join-Path $cache '7zr.exe') 'https://github.com/ip7z/7zip/releases/download/26.06/7zr.exe' `
    'e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc'
& $unpack x $nsis "-o$cache\nsis" -y -bso0
if ($LASTEXITCODE) { throw 'NSIS extraction failed' }
Write-Output 'Verified NSIS'
New-Item -ItemType Directory -Path "$cache\licenses" -Force | Out-Null
# Windows Desktop's runtime ZIP omits license files. WPF and WinForms use the same MIT text.
$github = 'https://raw.githubusercontent.com/dotnet'
Get-VerifiedFile "$cache/licenses/DotNet-WindowsDesktop.txt" "$github/wpf/v10.0.16/LICENSE.TXT" `
    'ae48df11a335dc1a615f4f938b69cba73bcf4485c4f97af49b38efb0f216353b' | Out-Null
Get-VerifiedFile "$cache/licenses/DotNet-WPF-ThirdPartyNotices.txt" "$github/wpf/v10.0.16/THIRD-PARTY-NOTICES.TXT" `
    'd23dba2fee20c6b59d8f7088ee9ed372459c952a319b7ca90f3eec370cc76eb9' | Out-Null
Get-VerifiedFile "$cache/licenses/DotNet-WinForms-ThirdPartyNotices.txt" "$github/winforms/v10.0.16/THIRD-PARTY-NOTICES.TXT" `
    '5a412b38efae0b162dc0893b319023f4cd14a8985a0f9f9ae01ac052b37a36eb' | Out-Null

function Test-FFmpegSource([string]$Path) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $file = [IO.File]::OpenRead($Path)
    try {
        $tar = [IO.Compression.GZipStream]::new($file, [IO.Compression.CompressionMode]::Decompress, $true)
        try {
            # The tar is deterministic. The gzip wrapper can vary between Git versions.
            return (Get-FileHash -InputStream $tar).Hash -eq '9ee90e644214e9092f768befba297d2a438ce78739233208d662d1074f75dfe7'
        } finally { $tar.Dispose() }
    } catch { return $false } finally { $file.Dispose() }
}

# Electron 45.8.1 pins Chromium 156.0.8078.157, whose DEPS supplies this FFmpeg revision.
$ffmpegCommit = '9db86ce5b5b454dfc96c435f9f0723012980c37f'
$ffmpegSource = Join-Path $cache 'licenses/Electron-FFmpeg-source.tar.gz'
if (!(Test-FFmpegSource $ffmpegSource)) {
    $git = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
    $checkout = (New-Item -ItemType Directory -Path (Join-Path $cache ('ffmpeg-' + [Guid]::NewGuid().ToString('N')))).FullName
    try {
        & $git -C $checkout init --bare --quiet
        if ($LASTEXITCODE) { throw 'Cannot prepare FFmpeg source checkout' }
        & $git -C $checkout -c credential.interactive=false -c http.lowSpeedLimit=1024 -c http.lowSpeedTime=30 `
            fetch --quiet --no-tags --depth=1 'https://chromium.googlesource.com/chromium/third_party/ffmpeg.git' $ffmpegCommit
        if ($LASTEXITCODE -or (& $git -C $checkout rev-parse --verify FETCH_HEAD) -cne $ffmpegCommit) {
            throw 'Cannot fetch pinned FFmpeg source revision'
        }
        $archive = Join-Path $checkout 'ffmpeg.tar.gz'
        & $git -C $checkout -c tar.umask=0002 -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz `
            "--prefix=ffmpeg-$ffmpegCommit/" "--output=$archive" $ffmpegCommit
        if ($LASTEXITCODE -or !(Test-FFmpegSource $archive)) { throw 'FFmpeg source archive did not match the pinned source' }
        Copy-Item -LiteralPath $archive -Destination $ffmpegSource
    } finally {
        $temporary = Get-Item -LiteralPath $checkout
        if ($temporary.Parent.FullName -ne $cache -or $temporary.Name -cnotmatch '^ffmpeg-[a-f0-9]{32}$' -or
            ($temporary.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected FFmpeg temporary directory' }
        Remove-Item -LiteralPath $temporary.FullName -Recurse -Force
    }
}
Write-Output 'Verified notices and corresponding FFmpeg source.'
