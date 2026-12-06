# Agent Note: Windows Electron Node 共享 daemon 启动

Status: implemented

## Problem

Windows 完整 Terminal 制品的 release smoke 在 20 秒时终止启动命令。取消外层计时后，Electron Node 子进程在就绪前返回 `daemon_absent`。隔离用户目录下的 `owner.json` 有 265 个字符，父目录已存在，普通 `CreateFileW` 仍返回路径找不到。同一运行时下，超过 MAX_PATH 的会话协调锁也使 CLI 代理请求在创建会话时失败。

## Decision

[共享 daemon 启动](../../../../apps/cli/host/daemon.ts)等待原 Windows 子进程报告就绪、退出或用户取消前台等待。[release smoke](../../../../scripts/release/release-smoke.ts)对应的启动命令也取消计时上限，直接核启动回执和原实例。取消等待后的原实例按 status 继续确认。[Windows daemon 记录](../../../../apps/service/src/daemon/windows-record.ts)和[短锁](../../../../packages/agent/src/platform/locks.ts)复用规范本地路径的 Win32 长路径转换，原身份、ACL、锁和关闭检查沿原对象执行。

Electron Node 的 CPU 采样显示，逐项准入时重复取缓冲区地址和分配元数据缓冲带来可见的开销。[原文件 scope](../../../../packages/agent/src/platform/windows-artifact-scope.ts)和[安全描述符 reader](../../../../packages/agent/src/platform/windows-security-descriptor.ts)在同步 Win32 读取路径复用私有的固定 backing buffer 和地址。每次仍对完整库存、原和当前 HANDLE、SHA、ACL 和关闭结果作原有核验。

## Alternatives considered

- 缩短隔离目录可以绕过长路径复现，真实长用户路径仍会失败。
- 加大启动计时只延后失败，用户确认先以原进程事件确认启动。
- 复用内容校验结果或省略重新打开对象会漏掉实际库存或 ACL 变化，完整校验合同按[原闭包成本决定](2026-10-17-windows-bundle-admission-cost.md)执行。

## Consequences

Windows 本机以真实长路径复验 daemon 与 CLI 代理，完整 smoke 按原实例完成 Web、停止和缺席确认。准入耗时按同一机器和相同库存的交替试验记录，数据及后续安装范围归[Terminal owner](../../../../apps/cli/docs/terminal-release.md#构建与操作)。
