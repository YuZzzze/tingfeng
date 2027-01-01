# 第三方许可

[LICENSE](LICENSE) 适用于听风自有源码。下列组件各自适用其上游许可证。安装后可在相应文件中查看许可原文和版权声明。

## 标准版与轻量版

| 组件 | 版本与许可 | 安装目录中的声明 |
| --- | --- | --- |
| 网页控制台 | React / React DOM 19.3.1、MUI Material 9.6.0、Emotion React 11.14.0 / Styled 11.14.1（MIT），Lucide React 1.94.0（ISC），以及 Vite 实际打入网页的传递依赖（MIT、BSD-3-Clause、ISC） | `panel/dist/third-party-licenses.md` |
| Node.js | 24.24.0，MIT 及其依赖的单独条款 | `licenses/Node.txt` |
| .NET Runtime / Windows Desktop | 10.0.16，MIT 及其依赖的单独条款。采集程序使用 Windows Desktop 中的 WPF 与 Windows Forms | `tools/dotnet/LICENSE.txt`、`tools/dotnet/ThirdPartyNotices.txt`、`licenses/DotNet-WindowsDesktop.txt`、`licenses/DotNet-WPF-ThirdPartyNotices.txt`、`licenses/DotNet-WinForms-ThirdPartyNotices.txt` |
| Tesseract | 5.5.3，Apache-2.0 | `licenses/ocr/tesseract.txt` |
| Leptonica | 1.87.0，BSD-2-Clause | `licenses/ocr/leptonica.txt` |
| libpng / zlib | libpng 1.6.59，libpng 上游许可。zlib 1.4，zlib 许可 | `licenses/ocr/libpng.txt`、`licenses/ocr/zlib.txt` |
| OCR 静态运行时 | LLVM-MinGW 20261215（UCRT x86-64），随程序链接的运行时适用各自条款 | `licenses/ocr/llvm-mingw.txt` |
| OCR 模型 | tessdata_fast 修订 `87416418657359cb625c412a48b6e1d6d41c29bd` 的 `chi_sim` 和 `eng`，Apache-2.0 | `licenses/ocr/tessdata_fast.txt` |
| 安装及卸载程序 | NSIS 3.0.4.1 工具包生成，使用 zlib 压缩模块。安装程序代码及其组件适用 NSIS 上游声明中的相应条款 | `licenses/NSIS.txt` |

OCR 按源码仓内的[构建脚本](https://github.com/YuZzzze/tingfeng/blob/main/ops/Build-Ocr.ps1)从固定版本源码构建。用于读取 PNG 的 Leptonica、libpng 和 zlib 静态链接进 `tesseract.exe`。

## 标准版

标准版包含 Electron 45.8.1（MIT），其运行时包含 Chromium 156.0.8078.157、Node.js 24.24.0 和多项第三方组件。完整声明随上游运行时分别位于 `client/LICENSE` 与 `client/LICENSES.chromium.html`。源代码与构建配置见 [Electron 45.8.1](https://github.com/electron/electron/tree/v45.8.1) 和 [Chromium 156.0.8078.157](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.157)。

`client/ffmpeg.dll` 是独立动态库，适用 LGPL-2.1-or-later 及上游声明所列条款。可用兼容的修改版替换该库，并可为调试其修改进行许可证允许的逆向工程。对应的 FFmpeg 源码及 Windows x64 构建配置随标准版提供，位于 `licenses/Electron-FFmpeg-source.tar.gz`。修订为 [Chromium FFmpeg 9db86ce5b5b454dfc96c435f9f0723012980c37f](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/9db86ce5b5b454dfc96c435f9f0723012980c37f)。

## 开发与验证工具

Vite、TypeScript、Playwright Core、.NET SDK、包管理器、7-Zip、CMake、Ninja 及 NSIS 编译工具由各自项目维护，并适用各自许可。网页控制台的依赖版本见源码仓内的[锁文件](https://github.com/YuZzzze/tingfeng/blob/main/panel/pnpm-lock.yaml)，生成的安装和卸载程序见上表。
