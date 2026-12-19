# Agent Note: No default local model concurrency limit

Status: implemented

## Problem

默认的本机模型许可让不同会话的网络请求互相等待。在只放开主对话的方案下，子 Agent、自动审核、压缩、图像工具仍共用4个许可，标题还单独排队。用户希望默认并发不受这两个人为上限限制。

## Decision

资源层只在可信宿主显式传入 modelConcurrency 时创建共享模型许可池和原有独立标题池。默认没有模型许可数，也不以 Infinity 或数值哨兵表示。模型派发和各个内部模型请求仍通过原授权、持久派发、取消、限时和失败结算；单会话的顺序、Shell 和浏览器、组装上下文等非模型资源边界不变。它只取代[标题生成决定](../architecture/2026-11-09-detached-session-title-metadata.md)中的默认标题队列，不改变实际调用和发布流程。

## Alternatives considered

- 只豁免主对话：不能解决子任务和审核请求仍受共享许可池约束，也会使标题请求继续排队。
- 改成更高的默认限额：仍会在新的阈值重复同一问题。保留显式宿主设置就能给受限集成保留原行为。

## Consequences

本机不会因为默认模型许可等待，提供商限流和机器资源仍会影响实际吞吐和延迟。模型失败、不可用和拒绝仍使用原路径。有关实现与验证，见[Agent owner](../../../../packages/agent/README.md)和[Service 回环回归](../../../../apps/service/test/isolated/model-concurrency.test.ts)。
