# Agent Note: 桌面更新沿用平台安装包

Status: implemented

## Problem

用户希望桌面端自动取得 GitHub 新版本。当前 Windows 安装器负责登记和更新目录，macOS 使用磁盘映像，运行中的桌面端还持有制品使用锁和未保存草稿。

## Decision

由 Main 按[发布契约](../../../../apps/desktop/docs/native-release.md#github-桌面更新)检查发布信息。系统确认框说明会话将停止，用户确认本次更新后才允许下载或使用缓存包。校验通过后自动请求退出，正常关闭后交给独立更新进程。Windows 受管覆盖安装和自动更新均保留原程序，先准备数据库再持久选择目标目录。在程序开始写入之前按制品身份核对并结束未决日志。健康检查失败时先判断最新数据能否无损回退，避免静默覆盖试启动期间的写入。Mac 由原应用签名的辅助程序在交换前写入恢复记录，签名启动器检查未完成交换。平台实测范围和限制见 [Native owner](../../../../apps/desktop/docs/native-release.md#更新中断与回退)。

## Alternatives considered

macOS 参考 [VS Code 的更新流程](https://github.com/microsoft/vscode/blob/main/src/vs/platform/update/electron-main/updateService.darwin.ts)，将首次安装 DMG 与后台更新 ZIP 分开。Kite 的 Electron 嵌在外层 Kite.app 内，应用身份、启动器和数据库切换都由外层负责。因此使用签名原生助手准备和交换整个应用，保存失败或父进程意外结束不构成安装授权。手动拖放不会触发自动迁移，实际签名与试启动资格见 Native owner。

- 仅跳转发布页需要用户自行匹配平台和验证文件，无法自动取得安装包。
- 先后台下载、再确认退出会在用户决定更新前占用网络和磁盘。提前确认让用户选择开始下载和后续停止会话的时机。
- 应用内自行覆盖运行目录会重复实现安装登记和使用锁处理。
- 仅交给系统打开 EXE 或 DMG 仍需手动选择安装和重启，无法一次确认完成升级。
- 先删除原版再登记新版会在异常中断时失去启动入口。仅确认进程存在也会把服务拒绝打开数据库的错误页当成正常启动。

## Consequences

需要公开的稳定 Release 和匹配的资产，发布源及其管理权限属于信任边界。下载校验与发行签名分别验证。自动更新入口必须随安装版交付。安装成功后自动启动，不要求用户再次确认。占用、权限或启动失败仍需提示和恢复。

Windows 参考 [VS Code 独立原生更新助手](https://github.com/microsoft/inno-updater)的职责划分，沿用 Kite 的 C++ 维护入口和版本目录。之前重复嵌入压缩 Electron 使安装包增加约 154 MB。现在只在维护入口绑定脚本、运行文件清单和摘要，在切换时从已校验的应用中独立保存 Node 与 FFI 模块。这样无需再次分发 Electron，故障目录缺少运行文件时仍能回退。不能用硬链接或指向活动目录的路径代替独立副本。

只有通过首次冷启动的版本可以替代上一次可用版本。已接收写入的数据库必须重新证明可以无损转换。成功切换后保留最近一份原件，较早的同库副本在后续提交时按七天期限清理。多个 Profile、隔离试启动和其他平台的取舍见[数据升级提案](../../proposed/architecture/2026-12-30-desktop-data-compatibility.md)。
