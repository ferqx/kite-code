# 文档入口

- [产品手册](handbook/README.md)：产品用途、共享概念、各客户端完整指南与参考。
- [Kite Agent 机制地图](development/agent-mechanisms.md)从一次请求讲清工作过程，也可以直接查[设计取舍](development/agent/decisions.md)和[精简依据](development/agent/simplification.md)。
- [开发文档](development/README.md)：架构、实现入口、技术契约与验证。
- [Agent 发布评测档案](development/agent-release-evaluations/README.md)：冻结基线、候选包定向复测与发布证据边界。
- [有效计划](plans/README.md)：尚未完成的工作与待决问题。
- [Agent Notes](../.agents/notes/README.md)：重要设计取舍、备选方案及其生命周期。

产品预期与当前实现分开核对。手册不从 Agent Note 推测功能，代码文档不重新定义用户操作。具体职责见[文档维护](development/documentation.md)。

新用户从产品手册选择对应客户端；开发者按任务进入所属 workspace。历史取舍仅在需要追溯时从相关 Agent Note 或 Git 定向读取。
