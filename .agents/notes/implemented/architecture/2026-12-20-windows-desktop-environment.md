# Agent Note: Windows 桌面端继承宿主环境

Status: implemented

## Problem

桌面端启动 Service 时丢失了 ProgramFiles(x86)，导致普通 Shell 中的 Visual Studio 预检无法定位已安装的 vswhere.exe。其他工具也可能依赖自定义变量。

## Decision

Windows 桌面端在[配对启动](../../../../apps/service/src/paired.ts)时直接继承主进程环境。此决定仅替代[统一用户配置](2026-10-15-single-user-configuration.md)中 Windows 桌面端不继承模型密钥环境变量的约定，凭据存储和其他宿主的规则继续有效。

## Alternatives considered

- 逐个补充系统变量仍会遗漏自定义工具配置。
- 经私有 stdin 单独传递 Shell 环境需要维护第二份环境和额外启动字段，用户明确选择直接继承。

## Consequences

Service 和普通 Shell 均可读取宿主已有的密钥，运行时选项也可能影响启动。命令的临时目录、网络策略和工具路径仍由执行器设置。[子进程测试](../../../../apps/service/test/isolated/paired-proxy.test.ts)覆盖变量继承和其他宿主的原有行为。
