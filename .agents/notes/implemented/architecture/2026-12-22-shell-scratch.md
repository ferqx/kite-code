# Agent Note: 受管 Shell 跨调用临时目录

Status: implemented

## Problem

每次 Shell 启动独立进程，单个 Job 的输出暂存区会由收集器回收。办公技能此前用用户工作区复用操作文件、草稿和预览，正常交付与执行失败都会留下这些文件。

## Decision

由 Service 命令绑定持有临时目录，按会话和工作区隔离。普通 Office 批处理使用标准输入，确需跨 Job 存储时用 `KITE_SCRATCH_DIR`。本决定替代[随包 OfficeCLI](2026-11-18-bundled-officecli-runtime.md)中关于中间文件位置的做法，保留原工具来源、单进程批处理与文件交付边界。

## Alternatives considered

- 只用标准输入可减少操作文件，但无法支持多次调用之间的文档复核和重试。
- 复用交付目录会混合成品和草稿，且目录可能已被回收。
- 在用户工作区按名称清理无法证明文件归属，可能误删同名文件。

## Consequences

[Shell 宿主](../../../../packages/agent/src/jobs/README.md#跨调用临时目录)在绑定释放和进程停止均确认后清理原目录。恢复须重新检查文件可用性。异常退出可能留存私有临时目录。工作区仍允许用户授权的任意写入，技能指导不能强制第三方程序遵守文件布局。
