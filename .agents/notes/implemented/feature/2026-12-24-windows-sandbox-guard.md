# Agent Note: Windows 沙箱安装和自动执行分离

Status: implemented

## Problem
共享机器安装服务不能代表每个用户都选择了 Auto。服务中断后旧会话也不能继续借用此前的环境状态。

## Decision
沿用[历史安装决策](2026-08-08-windows-sandbox-explicit-onboarding.md)中明确同意才提权的原则。当前服务不再依赖旧受管登录身份。Windows 用户主动启动安装，当前用户的选择和每次可用性分开验证。未就绪时仅暂停 Auto，不改存储或推断 Full。服务只能生成本次离线身份和限制，不接受业务命令。

## Alternatives considered
首次任务自动弹窗会打断普通输入。只在界面隐藏 Auto 无法约束旧会话、终端和共享宿主。将用户登录身份或文件权限交给服务会扩大提权接口。

## Consequences
宿主增加可用性核验开销。动态 WFP 规则只承担额外限制，不能单独保护持久回环豁免。适用边界见[Windows 沙箱](../../../../docs/active/windows-shell-sandbox.md#可选网络防护服务)。
