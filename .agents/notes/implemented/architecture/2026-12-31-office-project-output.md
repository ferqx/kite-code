# Agent Note: 离线项目脚本新建办公文件

Status: implemented

## Problem

macOS Auto 中，脚本成功生成演示文稿后，项目副本的文本检查拒绝写回。原工作区没有文件，最终回复也无法引用实际产物。相同交付物的可用性取决于使用哪个生成程序。

## Decision

后续[通用数据写回](2026-12-31-project-data-output.md)替代以下四种格式及根目录限定，保留已存在目标保护和办公文件一致性核验。

部分更新[项目副本的文本限制](2026-12-22-deterministic-authorization.md)。按结果路径、类型和原始基线判断普通离线脚本的新增文档，沿用[项目写回](../../../../packages/agent/src/jobs/README.md)的进程停止证明、配额、并发检查、补偿和恢复。只允许在根目录新建可识别的 DOCX、XLSX、PPTX 和 PDF。原有文档修改、测试、构建和格式化的约束不变。

## Alternatives considered

按生成工具名特批无法覆盖脚本和不同解释器。只看扩展名无法排除误命名的文件。允许任意二进制改动会把已有文件替换也纳入自动写回。

## Consequences

宿主只识别文件类型，不解压或执行文档，也不保证内容完整和排版正确。非标准容器可能无法识别。最终回复链接沿用原交付核验。见[项目写回回归](../../../../packages/agent/test/isolated/jobs/project-view.test.ts)和[交付回归](../../../../apps/service/test/isolated/shell-document-delivery.test.ts)。
