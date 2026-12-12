# 普通网页搜索

`@kite-ai/agent/tools/web-search` 导出 `createWebSearchExtension` 和中立的 `SearchPort`。Service 在 Run 装配时冻结提供商、账户和证据发布器；主模型只看到 `web_search({query})`。准确内置身份为 `builtin.web-search/web.search@1`，效果为 `network` 和 `external`，调用经过常规权限检查。设置页的测试搜索有独立的 Action 身份和授权。原生提供商搜索由模型执行器处理。

普通工具在当前 Session 为每个执行 ID 原子创建 `dispatch/<executionId>` 记录后才派发，不设每轮次数上限。旧 `budget/<runId>` 中已登记的执行 ID 继续阻止重复派发，旧记录的条数不影响新调用。并发、取消、崩溃及重启保留已登记执行的派发围栏。返回的远端资料、模型参数和子 Run 均不能改变账户。子 Run 的有效选择和角色约束由 Service 绑定。

源列表和正文引用分开保存。模型材料最多 16 KiB UTF-8；截断结果或后端回答的规范化响应可经普通 Artifact 查看。后端回答中的位置属于原回答，不能作为主模型正文的引用位置。执行证据通过当前工具执行的原始 scope 发布，已知请求数与未知用量分开保留。远端错误正文及凭据不进入返回材料。

[工具、权限和 SQLite 重开测试](../../../test/isolated/web-search/tool.test.ts) · [默认 Service 路由测试](../../../../../apps/service/test/isolated/web-search-routing.test.ts)

普通搜索在工具获准并登记派发后，以原 Tool Execution、提供方和查询发布 `searching` 证据，再调用提供方。后续状态在同一调用下读取。预写失败时不会发出请求。[工具测试](../../../test/isolated/web-search/tool.test.ts)

2026-12-06 Windows x64／Bun 1.4.4 使用真实 SQLite 和测试搜索端口。一个 Run 的九个独立查询均派发并保存证据，重开后逐个核实原执行的登记记录。另用已满的旧预留记录测试继续派发新查询、并发重复提交和旧执行重试。
