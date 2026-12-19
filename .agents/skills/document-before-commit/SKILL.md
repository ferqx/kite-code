---
name: document-before-commit
version: 2.3.0
description: Check and synchronize documentation when a change affects documented behavior or boundaries, or when preparing a Git delivery action.
invocation:
  allow_implicit: false
  allow_manual: true
context:
  mode: inline
  agent: code
input_schema:
  type: object
  properties:
    action:
      type: string
      enum: [design_complete, iteration_complete, stage, commit, push, pull_request]
  required: [action]
output_schema:
  type: object
  properties:
    status:
      type: string
      enum: [ready, blocked]
    documents_checked:
      type: array
      items:
        type: string
    documents_updated:
      type: array
      items:
        type: string
  required: [status, documents_checked, documents_updated]
capabilities:
  require: [builtin:read_file, builtin:shell_execute, builtin:edit_file, builtin:write_file]
  deny: []
effects:
  filesystem: write
  network: none
  external_state: none
approval:
  minimum: none
execution:
  timeout_ms: 300000
  max_attempts: 2
verification:
  mode: required
recovery:
  retry: never
---

# 文档同步与 Git 交付核对

触发时机、授权和收尾以[根 AGENTS](../../../AGENTS.md)为准；文档归属按[维护规则](../../../docs/development/documentation.md)。此 Skill 只判断当前 action，不授予 Git 或对外操作权限。

| action | 核对范围 |
| --- | --- |
| `design_complete` | 已确认设计的状态和产品／技术入口。设计尚未实现时，不要求运行测试通过。 |
| `iteration_complete` | 按实际 diff 核对负责文档和验收证据；只同步变化的事实，不把范围外的发布资格变成本次前置。 |
| `stage` / `commit` / `push` / `pull_request` | 按[Git 交付作用域](references/git-delivery.md)核对对应的工作区、暂存区或提交范围，不互相替代。 |

按[验证细则](references/validation.md)选择检查和可复用证据。文档检查能发现结构、链接和影响范围问题；负责文档是否准确，仍要对照实际改动与证据。

当前 action 的必要同步和适用门禁通过，才返回 `ready`；必要同步遗漏、门禁失败或影响本次交付的风险尚未核实，返回 `blocked` 并说明原因。明确与本次无关的既有问题只记为限制。按输出结构列出核对及修改的文档；不另建检查台账。
