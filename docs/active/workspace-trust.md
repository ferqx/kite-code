# 工作区信任与额外读取范围

状态：active

读取时机：调整项目登记、信任变更、额外目录授权或调用前工作区核验时。

验证：[权限管理](../../apps/service/test/isolated/permission-management.test.ts) · [HTTP 身份与修订](../../apps/service/test/isolated/permission-http.test.ts) · [权限配置](../../apps/service/test/isolated/permission-configuration.test.ts)

## 登记与授权

工作区登记允许发现元数据。显式添加项目时，[Service](../../apps/service/src/http/server/register-sessions.ts)按当前主体及原工作区核对是否可写首次信任，不能覆盖后来撤销的选择。普通目录加载和历史读取不签发新的许可。

[权限管理](../../apps/service/src/permission-management.ts)的 `readTrust` 返回当前工作区、控制修订、规范身份及额外读取范围。信任属于原 Store、主体和工作区。新增的额外读取范围须单独核实，不能因工作区已信任而自动放行。

## 变更与使用

`setTrust` 核对原命令和修订，写入前比较规范身份及适用的额外范围摘要。仅授权工作区时不包含额外目录。结果未知时查询原申请，不能用后来观察到的目录替换原请求。

工作区信任与[单项工具审批](authorization.md)、[项目 MCP 来源批准](mcp-project-approval.md)及[文件访问边界](file-reading-shared-boundary.md)分别生效。客户端展示的路径不能代替服务端核验。
