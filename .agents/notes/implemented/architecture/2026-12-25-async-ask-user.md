# Agent Note: 普通提问与继续执行分离

Status: implemented

## Problem

同步普通问答会占住本轮，用户未回答时 Agent 无法完成不依赖答案的工作。用户需要能晚答或跳过，而不增加任务目标、验收状态或批准门禁。

## Decision

默认根 `ask_user@1` 只发布问题；沿既有持久交互身份保存决定，并通过同一会话的引导输入交付。活动轮在安全边界接收，已完成轮走普通续答。显式停止关闭待答问题；跳过不推定答案或授权。范围归[工具 owner](../../../../packages/agent/src/tools/ask-user/README.md)和[交互 owner](../../../../packages/agent/src/storage/sqlite/interactions/README.md)。

## Alternatives considered

继续让模型轮阻塞会截断独立工作；另设任务目标和验收状态扩大了范围。采用现有 Interaction 与消息投递身份，避免另造等待协议，也不依赖 UI 重放原 Tool。

## Consequences

旧同步格式不迁移，不修改审批或计划审阅。验收分别观察同轮和迟答、停止、切换及重启、原问题渲染和去重；完整安装包交付仍是独立资格。
