# 听风 · 公众号监听助手

在 Windows 上监听「柚子小风」的最新文章。发现带作者标记的新留言或回复时，听风从微信画面裁出原图，经本机文字识别核对后保存。你也可以让自己的 QQ 机器人把原图发到手机私聊。

**[下载最新版 Windows x64 安装包](https://github.com/YuZzzze/tingfeng/releases/latest)** · [构建记录](https://github.com/YuZzzze/tingfeng/actions/workflows/windows.yml) · [反馈问题](https://github.com/YuZzzze/tingfeng/issues)

## 选哪个版本？

在下载页的 **Assets** 中选择一个以 `Setup.exe` 结尾的文件。`Source code` 是源代码，不是安装包。

| 版本 | 文件名包含 | 如何使用 |
| --- | --- | --- |
| 标准版 | `Standard` | 独立桌面窗口，支持系统托盘，适合日常使用。 |
| 轻量版 | `Lite` | 用浏览器打开本机控制台，不包含 Electron，适合低配置电脑。 |

两个版本的采集和推送功能相同，关闭管理界面不影响后台监听。安装包已包含运行库和 OCR，不用另装开发工具。当前安装程序未签名，可用 PowerShell 的 `Get-FileHash` 对照发布页上的 SHA-256。

## 第一次使用

1. 登录电脑微信，安装听风并打开桌面快捷方式。不需要手动启动后台，也不必先搜索公众号。
2. 选择 **仅本地采集** 或 **推送到手机 QQ**。点击 **检查微信并打开最新文章**，让软件操作微信窗口，核对文章标题、发布时间和留言数量。
3. 仅本地采集可直接确认启动。使用 QQ 时，准备能接收私聊和主动发图的机器人，在本机填写 AppID、AppSecret，验证并保存。
4. 用收图的 QQ 将一次性口令私聊发给机器人。试发一张测试图，手机实际收到后再确认，设置推送截止时间，最后启动监听。
5. 在总览检查 **最近完整读取** 和 **QQ 自动推送**。首次读到的已有留言不会批量推送；QQ 受理也不等于手机已收到。

## 日常使用与限制

- 目前固定监听「柚子小风」。默认北京时间交易日 09:10 准备，09:15–15:00 每 15 秒检查一次，含午休。当前交易日历覆盖 **2026 年**，未覆盖的日期不会自动采集。
- 保持 Windows 桌面解锁、微信在线、文章窗口可用。程序有时会把微信切到前台。不要关闭文章或遮挡截图区域。远程桌面断开后能否正常截图需要在目标机器验证。
- “盘外待机”不是故障。盘中如果最近完整读取时间停止更新，请检查微信窗口及运行日志。超过允许延迟或未通过核验的内容不会作为实时消息发送。
- 暂停推送时仍会采集，暂停监听时停止采集和推送。要完全停止请在总览选择 **更多监听操作 → 停止监听**。重启电脑后需重新启动监听。
- 两版共用 `%LOCALAPPDATA%\WechatCommentCloud\app` 下的配置和记录。升级、切换版本或卸载前，先停止监听并退出托盘；卸载会保留个人数据。不要同时运行两个发送实例。

## 隐私与反馈

控制台只接受本机连接。机器人凭证由当前 Windows 用户加密保存。截图和历史记录保存在本机；启用推送或主动试发时，相应图片会提交给 QQ。请仅在有权采集和转发相关内容时使用。

反馈问题时请提供软件版本、Windows 和微信版本、操作步骤及错误提示。不要公开凭证、绑定口令、控制台地址、原始截图或运行目录。

## 从源码构建

使用 Windows x64、PowerShell 7.4+、Node.js 24、pnpm 11、.NET 10 SDK 和 7-Zip。确保 `7z.exe` 在 PATH 中。在仓库根目录使用 PowerShell：

```powershell
pnpm --dir panel install --frozen-lockfile
dotnet build desktop/WechatDesktop.csproj -c Release
./ops/Get-BuildTools.ps1
./ops/Get-DistributionTools.ps1
./ops/Package.ps1 -ToolsRoot "$PWD/runtime/distribution-tools"
./ops/Test-Installers.ps1
```

产物位于 `release`。推送到 `main` 或手动运行 **Windows installers** 只构建和校验，不更新下载页。维护者推送与软件版本一致的 `vX.Y.Z` 标签后，工作流才会在校验两个安装包及其上传摘要后公开发布。
