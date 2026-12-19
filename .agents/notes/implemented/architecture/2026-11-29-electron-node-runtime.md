# Agent Note: 使用 Electron 内置 Node.js 运行 Kite

Status: implemented

## Problem

Kite 的开发入口和发行候选历来用 Bun 运行配套 Service 和终端客户端。用户要求 Service 和客户端复用 Electron 内置的 Node.js，同时用 Bun 安装依赖、构建和测试。运行时切换需要保留 Store 原文件身份、后台进程归属、启动准入及关闭确认。

## Decision

源码开发前门使用仓库固定 Electron 的 Node 模式启动 CLI、Web 网关及所属 Service。桌面开发的配套 Service 复用当前窗口的 Electron 可执行文件。开发重载生成一套 Service、workspace JS、SQLite Worker 和 SQL 迁移，沿原启动及退出协议切换。依赖安装、构建和测试使用 Bun。Node 定向测试从 Bun 启动实际 Electron Node 进程。 [本地开发](../../../../docs/development/local-development.md)

新建候选把 Electron 与 Node 版本绑定到闭合运行库存。独立 Terminal 纳入完整 Electron 目录。桌面专用与完整 Native 都由外层提供唯一一份 Electron，内层使用这份运行时须取得外层制品的准入证明。Node 主进程在递归校验期间读取 `.asar` 的实体文件，以校验实际分发字节。安装、回退和登记以[制品准入决定](2026-11-29-electron-node-release-boundary.md)为准。

Windows C 前门在 Electron 加载 DLL 或执行 JavaScript 前固定并验证首装候选的 Electron 完整库存及验证脚本。首装候选由私有记录绑定到已安装 marker。Native 保留原 C 到验证器、验证器到 Main 的两跳证书。活动候选的配套 Service、daemon、Shell 及辅助进程使用其自身的 Electron Node。桌面 Setup 从核准归档中流式复制同一份 Electron，卸载先将已安装的核准文件复制到自己的私有暂存，以便在不占用安装树的情况下删除原文件。旧版应用目录由 Setup 在原安装与登记流程内替换。维护继续使用原候选和数据锁。

Windows Electron Node 在[原生桥](../../../../packages/agent/src/platform/native-ffi.ts)用系统 C 运行库量取 C 字符串长度，再复制相应字节进行 UTF-8 解码。Windows 权限初始化读取 SID 时保留原指针的分配及释放约定。

SQLite Store 使用固定摘要和实际 source ID 核验的 SQLite 3.53.4 动态库，通过原生 SQLite API 保留 `SQLITE_OPEN_NOFOLLOW`、prepared statement 释放、WAL 和关闭回执。macOS 的 Worker 继续核对原 Mach 线程权利。当前实现和命令见[本地开发](../../../../docs/development/local-development.md)及[SQLite owner](../../../../packages/agent/src/sqlite-engine.README.md)。

## Alternatives considered

- 独立 Node.js 发行版可以运行同一组 JS 构建产物。用户选择了 Electron 自带的 Node.js，开发链按仓库的 Electron pin 选择实际可执行文件。
- 直接用 Electron 的 `node:sqlite` 打开 Core 数据库可以共用嵌入式 SQLite。实际验证中该 API 跟随符号链接，现有 Core 打开契约要求原生 `NOFOLLOW`，因此 Store 采用同一已审查 SQLite 来源的原生接口。
- 在 Node 中模拟 Bun 全局会使 Node 实际运行证据与宿主机制相互混淆。各 owner 调用当前 runtime 支持的具体接口，Bun 回归仍可在 Bun 上验证原行为。
- Windows 直接使用 Koffi 的 NUL 终止字符串解码在 Electron 44.3.0 上触发进程退出。定长字节读取在同一原生地址和同一 Electron 进程中通过，因而在共用桥接处修复。

## Consequences

配套 Service 的运行时来自宿主或候选，当前有效进程和 SQLite 写入身份继续由原准入、锁和退出回执证明。macOS arm64 的开发、安装和 Node Worker 证据分别由[桌面发行](../../../../apps/desktop/docs/native-release.md)、[测试体系](../../../../tests/README.md#electron-node-运行时回归)和[SQLite owner](../../../../packages/agent/src/sqlite-engine.README.md)维护。Windows 本机证据归[桌面离线安装](../../../../apps/desktop/docs/native-release.md#windows-x64-离线安装)与 [Windows Shell](../../../../docs/active/windows-shell-sandbox.md)。各平台的签名、安装、更新及回退资格按[发布边界](../../../../docs/active/release-control.md)独立记录。
