# Agent Note: 发行制品仅接收 Electron Node

Status: implemented

## Problem

Electron Node 迁移的最初方案曾保留 POSIX 回退到旧 Bun 候选的路径。它依靠两套稳定前门、运行时与对应的资格测试。用户要求新版结束对旧 Bun 候选的支持，构建和测试继续使用 Bun。 [运行时迁移决定](2026-11-29-electron-node-runtime.md)

## Decision

Terminal 与 Native 的安装、版本选择和标准 CLI 登记要求 Electron Node 候选。POSIX 稳定终端前门只调用对应候选的 Electron Node launcher。Windows 继续由原生前门与 Node 验证器准入当前候选。旧清单仍可离线校验，并由原所有权和使用锁约束受管卸载。既有 Profile 位于安装根外。

发布矩阵验证拒绝旧运行时，以及 Electron Node 候选的真实安装、更新、回退、冷读、关闭和保数据卸载。固定 Bun 前驱的记录保留在原位置。 [发布边界](../../../../docs/active/release-control.md)

## Alternatives considered

- 保留旧 Bun 候选作为显式回退目标会让新版前门继续选中旧运行时，也要求继续为两种运行时取得跨版本资格。用户选择结束这项支持。
- 停止解析旧清单会让既有受管安装失去完整库存核验和安全卸载。保留原清单校验可服务这些离线操作。

## Consequences

回退仍只交换已验证候选的代码指针。活动使用锁、Profile 保留、维护恢复和冷读零重放仍由原机制负责。Windows 旧 Bun 前门需要重新安装，包外 Profile 仍使用原位置。平台证据分别记在 [Terminal owner](../../../../apps/cli/docs/terminal-release.md) 和 [Native owner](../../../../apps/desktop/docs/native-release.md)。
