# Agent Note: Codex 与 OpenAI 通过独立调用交付生成的图片

Status: implemented

## Problem

用户希望 Kite 通过本机 Codex 登录和 OpenAI 连接输出图片。既有视觉结果交给模型阅读，工具过程可以折叠。生成的原图需要直接交给用户，另有可能计费的外部请求。OpenAI 既有会话还可能使用 Chat Completions。

## Decision

两种连接使用当前账户的 Images 接口，宿主按实际绑定提供一个普通受权工具。授权在独立请求之前完成。生图只发送图片描述和宿主选择的参数，提供商中断时保留原尝试的不确定性。成功获取并校验的原始 PNG 随执行归档，成功事务把同一引用登记为会话交付。桌面在对话中显示，终端可按交付名导出。详见 [Service](../../../../apps/service/README.md#图片生成) 和 [交付边界](../../../../packages/agent/src/business/output-collection.README.md#生成的图片)。

用户希望跟随最新版本。OpenAI 每次获准生图后只查本连接目录，沿用相同凭据和网络配置，按正式版号选择，保留未取得目录时的已知默认值。Codex 发布的产品版本和它发送的请求标识分开核对，沿用官方客户端的登录路由。记录请求标识不代表服务端承诺使用同名底层模型。

用户确认生成图属于输出文件，正文直接显示并可点击放大，普通文件列表不重复展示。登记时记录生图来源，在分页前区分原图和普通交付，让同名、同内容的普通图片仍可单独列出。文件库、原图下载与终端的[图片导出](../../../../apps/cli/README.md#生成图片的导出)保留原交付身份。单次请求没有进度事件，[桌面卡片](../../../../apps/desktop/docs/conversation.md#生成图片)只在确认派发后显示明示的估算，成功或未知始终以原执行记录为准。

## Alternatives considered

- 固定使用 `chatgpt-image-latest`。该别名[已停用](https://developers.openai.com/api/docs/models/chatgpt-image-latest)。依次尝试多个版本可能重复计费，因此只在首次提交前选定一个型号。

- 只使用 Responses 内置生图。模型可直接看到上下文图片，但 Chat Completions 需要另一条实现，且原模型请求中发生的付费调用无法逐次等待 Kite 工具审批。
- 沿用看图工具的 `modelImages`。后续模型会收到额外视觉输入，且图片随工具过程折叠。文生图交付只需要原始凭据与用户可见的原图。
- 自动写入工作区再由 Shell 收集。会额外引入本地写权限、路径冲突和平台依赖。

## Consequences

当前支持单次生成一张静态 PNG，编辑历史图片需要单独确定输入来源和发送范围。新连接和代理需要实现 Images 路径。请求失联时无法确认是否扣费，重开、查看与导出均不能触发重放。[本地回归](../../../../apps/service/test/isolated/image-generation.test.ts)核对出站请求、授权、原图和历史，不保证实际账户资格。
