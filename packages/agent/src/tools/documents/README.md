# 内置办公资源和 PDF

默认 Service 使用普通文件和[最终回复中的交付链接](../../runtime/final-files.ts)交付。默认构建不打包文档助手、启动器或专用校验脚本。空目录构建与模型可发现的资源范围由[构建回归](../../../test/isolated/tools/documents/office.test.ts)核对。

## 内置 Office Skills

Kite 从 OfficeCLI 上游提交 `5fbf766` 改编三个办公技能。随包的 `docx`、`xlsx` 和 `pptx` 与 `pdf` 位于同一级，分别对应配置 ID `office.docx`、`office.xlsx`、`office.pptx` 和 `office.pdf`。OfficeCLI 技能标注修改，办公资源根目录收录上游 `LICENSE`、`NOTICE` 和 `THIRD-PARTY-NOTICES.txt`。 [OfficeCLI 上游技能](https://github.com/iOfficeAI/OfficeCLI/tree/5fbf766408a9d55f02dc94874e48634999c854c2/skills) · [PDF 上游](https://github.com/anthropics/skills/tree/1780c5e5a552fd4d1c9d6a7b0cab26b0c2bef064/skills/pdf)

构建核对清单里的字节数与摘要，将资源复制到 `skills/office`。知识源按 `builtin:office.<配置后缀>` 提供校验后的正文和声明的文本资源。四个技能目录直接位于只读的 `KITE_OFFICE_SKILLS_DIR` 下。技能直接调用随包工具目录中的 `officecli`，保存位置由 Agent 在当前 Shell 授权范围内选择。主会话最终回复中链接的本轮新建或更新且类型受支持的文件通过核验后进入普通交付。 [资源清单](../../../../office/assets/manifest.json) · [构建](build-assets.ts) · [知识源](../../skills/office-source.ts) · [随包运行时取舍](../../../../../.agents/notes/implemented/architecture/2026-11-18-bundled-officecli-runtime.md)

改编后的技能按 Shell 工具报告的环境执行，提供 PowerShell 和 Git Shell 示例。常规编辑通过标准输入把 UTF-8 JSON 传给单进程 `officecli batch`。编辑副本、操作文件、校验结果和预览使用普通授权路径。普通引用不会自动归档。版面复核使用可用的预览或查看器。无可用预览时仍检查结构和成品内容，说明未核实的版面。引用保留来源编号，要求数据可编辑的图表需检查图表及其数据源。 [Shell 约定](../shell.README.md) · [交付约定](../../business/output-collection.README.md)

## 跨轮工作副本

后续轮次可以按历史消息中的路径访问仍在授权范围内的工作文件。工作文件可能变化或消失。要读取确定版本时，可选择历史交付快照作为附件。附件按本次执行身份和实际输入授权。

## 成品路径与交付

保存位置由 Agent 在实际权限内选择。宿主在成功结束时检查最终回复中的本地文件链接，按目标类型及本轮创建或修改时间筛选，通过核验后关联不可变快照。文件别名按文件身份去重。隔离副本写回失败时，仍与原对象和基线内容一致的文件不能冒充新版本。见[交付约定](../../business/output-collection.README.md)。

## PDF 读取、渲染与交付

桌面预览通过 [PDF Worker](pdf-worker.ts) 使用固定的 PDF.js、Canvas 和本地资产分页读取和渲染。[预览接口](../../../../../apps/service/src/output-previews.ts)返回页图字节和文字层，不向模型提供路径或 Shell 命令。默认构建只有预览 Worker 和 PDF 技能，缺少旧版手册所述的随包 Shell 助手。受管 Shell 可使用环境内的 PDF 依赖，把页图写入普通授权工作区后交给 `view_images`。协调目录和已停用的临时目录别名均不可用作交接路径。PDF 文件沿用通用交付规则。

## 固定资产与执行边界

[文档构建](build-assets.ts)准备技能、PDF Worker 及字体。[Shell 构建](../../jobs/prepare-shell-tools.ts)准备 OfficeCLI。生产验证使用普通 Shell 跨进程读写工作文件、创建 PPTX，并校验分页运行时及字体。技能和随包程序不附带额外目录授权。

## 验证

以下记录对应各自日期的版本，包含当时使用的旧交付流程。

内置 Skill、源文件边界和排他导出由隔离测试覆盖。构建资源后运行 PDF 脚本可检查中文字符实际栅格、合并、页面操作、叠加、表单及溢出拒绝。 [隔离测试](../../../test/isolated/tools/documents/office.test.ts) · [PDF 实际文件冒烟](../../../scripts/pdf-documents-smoke.ts)

2026-11-19 在 Windows Kite 桌面以 PowerShell 7.6.9 和 OpenAI `gpt-6-luna` 中等思考交付已有的五页 PPT。最终模型请求含交付回执，回复写入回执中的盘符路径。重开同一轮后分别从正文链接和文件卡显示五页，归档与保存文件的 SHA-256 相同。

2026-11-18 直接运行三个改编技能的 Quick Start 脚本和 JSON 操作数组。系统 PowerShell 5.1、PowerShell 7.6.9 与 Git Shell 的九组用例均通过，涵盖工作区落盘、中文内容回读、Excel 公式结果和单独调用复制成品。并行构建期间一次 XLSX 批处理报告内存不足，串行复验通过。

2026-11-16 在 Windows x64 与 Bun 1.4.4 下，单独构建办公资源后，用上游 Git 对象核对源码和构建产物中的 124 个文件，11 个 OfficeCLI 正文加载与对应文件一致。受控模型在真实 Service 中分别选择基础技能，经受管 PowerShell 调用 OfficeCLI 1.0.161，完成 DOCX、XLSX、PPTX 的生成、归档和回读，并修改和归档了 PPT 的工作副本。该验证覆盖本机技能选择和文件交付。 [技能与资源回归](../../../test/isolated/tools/documents/office.test.ts) · [Desktop 选择回归](../../../../../apps/desktop/test/isolated/native-office-toolbar-dom.test.tsx)

同日在 Windows x64 隔离 Kite Service 实测 `gpt-6-luna`。模型请求均使用 `reasoning.effort=high`，受管 PowerShell 通过临时 PATH 解析 OfficeCLI 1.0.161。PPT 原始轮加载 `office.pptx`，先后遇到跨 Shell 暂存路径失效、OfficeCLI 驻留启动和文件占用问题、PowerShell JSON 参数与脚本作用域错误。模型改用工作区副本和标准输入的 `officecli batch` 完成五页演示稿，验证后复制到最终 Shell 的输出目录。对照轮在测试 Shell 设置 `OFFICECLI_NO_AUTO_RESIDENT=1`，并在请求中明确工作副本与最终交付位置，单条 `add` 成功落盘，也完成五页交付。两份归档分别经新 Client 连接回读，核对 ZIP 内容并在隔离 Kite 原生预览中逐页切换。两轮的 OfficeCLI `screenshot` 均在受管 Shell 因 Chromium Crashpad 启动失败。

Word 原始轮在输出目录和工作区的两次单条 `set` 均遇到文件占用，未交付修改稿。关闭自动驻留后直接对工作副本执行 `set`，归档修改稿并在原生预览读到目标文字。原件 SHA-256 一致，ZIP 差异只包括目标文字、对应段落的文本修订 ID 和 OfficeCLI 修改时间。Excel 原始轮在写入失败前归档了同名副本，最终回读摘要与未编辑的原件相同。关闭自动驻留且跳过显式 `open` 后，归档的 `Sheet1!B2` 为 12，`B4` 保留 `SUM(B2:B3)`。OfficeCLI 读取时算出 15，但归档 XML 缺少 `B4` 的缓存值。Kite 原生预览中的 ExcelJS 对该归档的 `x:` 工作簿标签解析失败，改为等价默认命名空间后仍在 `ap:` 扩展属性处失败。诊断副本规范化两处命名空间写法后可以打开，原缓存仍显示“计算结果不可用”。用 OfficeCLI 在另一个诊断副本重新写入同一条公式得到 `<v>15</v>`，规范化命名空间后 Kite 预览显示 15。六个完整会话的 94 次模型请求均返回 HTTP 200。 [Excel 原生预览](../../../../../apps/desktop/electron/xlsx-preview.tsx)

~~~sh
bun packages/agent/scripts/pdf-documents-smoke.ts
~~~
