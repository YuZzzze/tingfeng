param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
$cache = Join-Path (Split-Path $PSScriptRoot) 'runtime/downloads'
New-Item -ItemType Directory -Path $cache -Force | Out-Null
$work = [IO.Directory]::CreateTempSubdirectory('tf-ocr-').FullName
$prefix = Join-Path $work 'install'
$oldPath = $env:Path

function Expand-VerifiedArchive([string]$Name, [string]$Url, [string]$Hash) {
    $archive = Join-Path $cache "$Name.zip"
    if (!(Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive).Hash -ne $Hash) {
        curl.exe -fsSL --retry 3 --connect-timeout 15 --max-time 360 -o $archive $Url
        if ($LASTEXITCODE -or (Get-FileHash -LiteralPath $archive).Hash -ne $Hash) { throw "Invalid archive: $Name" }
    }
    tar.exe -xf $archive -C $work
    if ($LASTEXITCODE) { throw "Extraction failed: $Name" }
}

function Build-Library([string]$Source, [string[]]$Options) {
    $build = Join-Path $work "build-$Source"
    $map = '-ffile-prefix-map="' + $work.Replace('\', '/') + '=."'
    & cmake.exe -S "$work/$Source" -B $build -G Ninja `
        "-DCMAKE_INSTALL_PREFIX=$prefix" "-DCMAKE_PREFIX_PATH=$prefix" `
        "-DCMAKE_C_FLAGS=$map" "-DCMAKE_CXX_FLAGS=$map -D_USE_MATH_DEFINES -DTESSERACT_DISABLE_DEBUG_FONTS" `
        '-DCMAKE_BUILD_TYPE=Release' '-DBUILD_SHARED_LIBS=OFF' '-DCMAKE_EXE_LINKER_FLAGS=-static -s' `
        '-DCMAKE_C_COMPILER=clang.exe' '-DCMAKE_CXX_COMPILER=clang++.exe' `
        '-DCMAKE_DISABLE_FIND_PACKAGE_PkgConfig=ON' @Options
    if ($LASTEXITCODE) { throw "Configure failed: $Source" }
    & cmake.exe --build $build --parallel 4
    if ($LASTEXITCODE) { throw "Compile failed: $Source" }
    & cmake.exe --install $build
    if ($LASTEXITCODE) { throw "Staging failed: $Source" }
}

try {
    $toolchain = 'llvm-mingw-20261215-ucrt-x86_64'
    $cmake = 'cmake-4.5.2-windows-x86_64'
    Expand-VerifiedArchive $toolchain "https://github.com/mstorsjo/llvm-mingw/releases/download/20261215/$toolchain.zip" `
        '3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797'
    Expand-VerifiedArchive $cmake "https://github.com/Kitware/CMake/releases/download/v4.5.2/$cmake.zip" `
        '146cb18047db605762c0ac1297fc52236d6d03ac0b866a40bbd680534d96d01d'
    Expand-VerifiedArchive 'ninja-1.13.2' 'https://github.com/ninja-build/ninja/releases/download/v1.13.2/ninja-win.zip' `
        '07fc8261b42b20e71d1720b39068c2e14ffcee6396b76fb7a795fb460b78dc65'
    Expand-VerifiedArchive 'zlib-1.4' 'https://codeload.github.com/madler/zlib/zip/refs/tags/v1.4' `
        '64f72be1b529f25bfb3f004f9a0ef8d1e51ebc36ca13fe383af1d5ee51cb7010'
    Expand-VerifiedArchive 'libpng-1.6.59' 'https://codeload.github.com/pnggroup/libpng/zip/refs/tags/v1.6.59' `
        '6fd97a1e5e2ac55cec0a538a9800a351eb3844086736291844ebd12db72ba433'
    Expand-VerifiedArchive 'leptonica-1.87.0' 'https://codeload.github.com/DanBloomberg/leptonica/zip/refs/tags/1.87.0' `
        '2cfb7ebe6036f3d017280fa9a000c9699ab28be8dff8be8e2e948e2c79917eda'
    Expand-VerifiedArchive 'tesseract-5.5.3' 'https://codeload.github.com/tesseract-ocr/tesseract/zip/refs/tags/5.5.3' `
        '697d7bf55b53a6c90f5041ffa548f7085aee921da45342c42d57b7cbcb2fa16d'

    $env:Path = "$work\$toolchain\bin;$work\$cmake\bin;$work;$oldPath"
    Build-Library zlib-1.4 @('-DZLIB_BUILD_SHARED=OFF','-DZLIB_BUILD_TESTING=OFF')
    # FindZLIB on MinGW looks for libz.a, while zlib names its static library libzs.a.
    Copy-Item -LiteralPath "$prefix/lib/libzs.a" -Destination "$prefix/lib/libz.a"
    Build-Library libpng-1.6.59 @('-DPNG_SHARED=OFF','-DPNG_TESTS=OFF','-DPNG_TOOLS=OFF')
    Build-Library leptonica-1.87.0 @(
        '-DSW_BUILD=OFF','-DSTRICT_CONF=ON','-DENABLE_GIF=OFF','-DENABLE_JPEG=OFF',
        '-DENABLE_TIFF=OFF','-DENABLE_WEBP=OFF','-DENABLE_OPENJPEG=OFF'
    )
    Build-Library tesseract-5.5.3 @(
        '-DBUILD_TRAINING_TOOLS=OFF','-DGRAPHICS_DISABLED=ON',
        '-DDISABLE_CURL=ON','-DDISABLE_ARCHIVE=ON','-DDISABLE_TIFF=ON','-DENABLE_NATIVE=OFF',
        '-DENABLE_CCACHE=OFF','-DENABLE_NINJA_POOL=OFF'
    )
    $exe = "$prefix/bin/tesseract.exe"
    if ([Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($exe)).Contains([IO.Path]::GetFileName($work))) {
        throw 'Unexpected build path in OCR binary'
    }
    $imports = & llvm-objdump.exe -p $exe | Where-Object { $_ -match 'DLL Name:' }
    if ($LASTEXITCODE -or !$imports -or ($imports -notmatch '^\s*DLL Name:\s+(KERNEL32|api-ms-win-crt-[a-z0-9-]+)\.dll\s*$')) {
        throw "Unexpected OCR imports: $imports"
    }
    $version = & $exe --version
    if ($LASTEXITCODE -or !($version -match '^tesseract 5\.5\.3') -or !($version -match 'libpng 1\.6\.59')) {
        throw "Unexpected OCR build: $version"
    }

    $ocr = Join-Path $Destination 'ocr'
    $licenses = Join-Path $ocr 'licenses'
    New-Item -ItemType Directory -Path $licenses -Force | Out-Null
    Copy-Item -LiteralPath $exe -Destination $ocr
    Copy-Item -LiteralPath "$work/zlib-1.4/LICENSE" -Destination "$licenses/zlib.txt"
    $leptonica = "$work/leptonica-1.87.0"
    Copy-Item -LiteralPath "$leptonica/leptonica-license.txt" -Destination "$licenses/leptonica.txt"
    # The PNG reader also carries Milner Technologies' copyright.
    Get-Content -LiteralPath "$leptonica/src/pngio.c" -TotalCount 26 | Add-Content -LiteralPath "$licenses/leptonica.txt"
    Copy-Item -LiteralPath "$work/tesseract-5.5.3/LICENSE" -Destination "$licenses/tesseract.txt"
    $png = "$work/libpng-1.6.59"
    Get-Content -LiteralPath "$png/LICENSE","$png/LICENSES/MIT.txt","$png/LICENSES/MIT-0.txt" -Raw |
        Set-Content -LiteralPath "$licenses/libpng.txt" -Encoding utf8
    $runtime = "$work/$toolchain/x86_64-w64-mingw32/share/mingw32"
    Get-Content -LiteralPath "$work/$toolchain/LICENSE.TXT","$runtime/COPYING.MinGW-w64-runtime.txt",`
        "$runtime/COPYING.MinGW-w64.txt","$runtime/COPYING.winpthreads.txt" -Raw |
        Set-Content -LiteralPath "$licenses/llvm-mingw.txt" -Encoding utf8
    Write-Output $version
} finally {
    $env:Path = $oldPath
    $directory = Get-Item -LiteralPath $work
    if ($directory.Parent.FullName -ne [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -or
        !$directory.Name.StartsWith('tf-ocr-') -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected OCR temporary directory'
    }
    Remove-Item -LiteralPath $directory.FullName -Recurse -Force
}
