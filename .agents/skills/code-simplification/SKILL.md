---
name: code-simplification
version: 1.2.0
description: Simplify a code path, architecture, or repository by removing evidenced redundancy while preserving supported behavior and contracts. Use for requests to streamline, de-duplicate, or reduce overengineering in code; not for feature removal or performance work without a separate request.
invocation:
  allow_implicit: false
  allow_manual: true
context:
  mode: inline
  agent: code
input_schema:
  type: object
  properties:
    scope:
      type: string
      description: Path, module, flow, current diff, or repository to simplify; infer from the user request when omitted.
    mode:
      type: string
      enum: [review, apply]
      description: Review candidates only or implement the authorized simplification.
  required: []
output_schema:
  type: object
  properties:
    status:
      type: string
      enum: [complete, partial, blocked]
    summary:
      type: string
    changed_files:
      type: array
      items:
        type: string
    verification:
      type: array
      items:
        type: string
    remaining_unknowns:
      type: array
      items:
        type: string
  required: [status, summary, changed_files, verification, remaining_unknowns]
capabilities:
  require: [builtin:read_file, builtin:search_content, builtin:search_files, builtin:shell_execute, builtin:edit_file, builtin:write_file]
  deny: []
effects:
  filesystem: write
  network: none
  external_state: none
approval:
  minimum: none
execution:
  timeout_ms: 1800000
  max_attempts: 1
verification:
  mode: best_effort
recovery:
  retry: never
---

# 代码精简

按请求选择 `review` 或 `apply`。前者只报告有证据的候选；后者只实施授权范围内的精简。评审 diff 只报告该 diff 引入或加重的问题。整仓或多 workspace 任务先读[全仓覆盖与验收](references/repository-wide.md)。

1. **先确定不能变的结果。** 对照 owner 文档、生产调用和相关断言，列出受影响的外部行为。按改动保留接口、错误、权限、提交点及取消／恢复语义；遇到需求与实现冲突，先说明证据，不把现状当成承诺。
2. **沿调用链找根因。** 找到重复决策或状态的实际 owner 和生产消费者，再判断能去掉哪一层。没有静态引用不足以证明动态入口、公开接口或兼容分支无用。跨层或大的候选读[候选证据与取舍](references/candidate-analysis.md)；只移位置或增加转发不算精简。实现选能消除根因的最小自洽范围，不按行数压缩，也不借重构改变产品行为。
3. **验证候选确实变少且行为不变。** 风险路径先建立基线，再跑受影响的验证。跨层写入、并发或恢复核对提交前失败、回执不明、重复或晚到事件中与改动相关的情况；能稳定区分对错的重复问题，优先用现有检查或回归测试锁住，不再追加通用提醒。证据不足的候选留待核实，不删、不声称通过。

交付说明实际消失的复杂度、保留行为的证据及未验证范围。部分完成返回 `partial`；缺少必要授权、输入或外部条件才返回 `blocked`。需要核对方法依据时读[来源与取舍](references/principles.md)。
