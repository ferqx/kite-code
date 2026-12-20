# TUI 本地化规范

本页是 `apps/kite-cli` 的 owner-local current authority，覆盖 Kite Code 自有 TUI 文案和 locale 切换。

## Locale authority

- 用户级 `language` 偏好是 locale authority；它属于 `apps/kite-cli/src/preferences/**` 的纯 UI-local
  preference，不属于 Service config 或 App Control。`/language` 只打开选择器，确认后立即切换当前 TUI。
- 所有 Kite Code 自有标题、状态、快捷键、空态、错误和交互说明从统一 catalog 读取。
- Slash command 的名称与帮助来自共享 command metadata；catalog 只为实际注册的 TUI command 提供说明。
  发布与遥测状态由既有配置/CLI 入口负责，TUI 不注册 `/release` 或 `/telemetry`，也不保留其孤立译文。
- `/status`的命令说明、App Server transport/profile/build/version、client version与`same_build|exact_protocol` pairing提示使用
  同一中英文catalog；PID、ISO时间与version/build identity原样显示。稳定的
  稳定语义先于本地化产生，不能从译文反推状态；显式daemon的build只作诊断，`protocolCompatible`必须来自initialize的exact
  version/capability验证。
- Web origin不属于TUI状态；旧`serviceStatus.web*` catalog key与异步discovery已删除，`kite web`的CLI错误直接来自typed daemon状态。
- 旧`serviceStatus.*`、PID/build-drift启动告警与`tui:fresh`文案全部删除；`/status` unavailable只使用
  `appServerStatus.unavailable`，不能恢复Service身份分支。
- Runtime event、command、failure code、status 枚举和 provider 返回值保持稳定英文机器值，不进入翻译 key。
- 状态推导先生成稳定语义值，渲染边界再映射当前 locale；禁止从译文反推状态。

## 文案边界

- 中文是默认仓库 current 文档语言；产品可见 locale 至少保持现有中文/英文目录完整。
- 路径、命令、模型名、Provider 名、schema 字段和用户/模型原文不翻译。
- Workspace Trust 的external-read scope说明使用统一中英文key；Service投影的canonical root逐项原样显示且不翻译，
  文案必须明确为只读访问，不能把scope描述成命令级批准或Full filesystem权限。
- 可见错误只使用已脱敏的 bounded projection，不把 Provider 原文、credential、Artifact locator 或内部 identity 拼入译文。
- Approval 的 queue sequence、generation 与 interaction ID 是内部 durable identity，不注册可见翻译 key。普通 user
  route 不显示“人工审批”标签；Auto route 仍翻译为“自动审查”。面板只翻译当前请求和用户动作，原始 command 不翻译；
  已删除无生产消费者的匹配数量与批量释放文案，settlement 继续使用未展示的 exact identity。确认提交中与 receipt 未接受的错误按
  connection、expired、state-changed 或 unknown 分类使用中英文 catalog key；不显示 raw transport 错误、protocol payload
  或内部 identity。
- 推荐标记、动作动词和快捷键说明由 catalog 统一生成，页面不得维护第二份同义字符串。

## 布局

- 翻译后仍遵守 display-width 截断和 Overlay 四区布局；不得用固定字符串长度代替 `string-width`。
- 数量、位置和步骤计数使用结构化参数，不通过拼接英文句子生成其他 locale。
- locale 切换只推进 visual RenderEpoch，在一次同步提交中重绘当前 viewport；不改变 Runtime、Session、approval、MCP、
  Timeline identity 或配置 revision，也不向原生 scrollback 追加第二份历史。

## 验证

`bun test apps/kite-cli/test`、语言/Overlay/StatusBar 定向测试和相关 TUI PTY scenario。

## 当前覆盖与失败行为差异

本页“自有文案统一 catalog、确认后切换语言”是预期，当前尚未全部实现：[StatusBar](../src/tui/StatusBar.tsx)、[ToolCardBlock](../src/tui/components/ToolCardBlock.tsx)、[slash 参数错误](../src/tui/hooks/use-slash-command.ts)、会话/rewind 错误与[粘贴占位](../src/tui/components/InputLine.tsx)仍有固定中英文。不能把这些自有提示归入模型原文的免翻译范围。

[TUI handleLanguageSelect](../src/tui/index.tsx) 仅在 saveUserLanguage 成功时更新内存 locale；[catalog](../src/tui/i18n/messages.ts) 的 language.saveFailed 却称本次会话已切换。当前保存失败时选择器关闭但语言保持原值。需统一行为与提示，并补保存失败断言；现有 [i18n tests](../test/tui-i18n.test.ts) 的 locale解析与候选渲染不证明这些分支已覆盖。
