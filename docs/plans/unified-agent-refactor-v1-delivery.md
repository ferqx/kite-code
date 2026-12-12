# V1.3 服务、客户端与交付边界

[§0—23 设计基线](unified-agent-refactor-v1.md) · [实施结果与未取得资格](unified-agent-refactor-v1-progress.md)

## 24. 唯一 HTTP 业务契约

### 24.1 Service 的责任

`apps/service` 使用 Hono/Bun 装配路由、认证、SSE、配置和 Runtime。HTTP handler 直接调用 `agent` 公开应用接口；不能把旧 RuntimeProtocol/JSON-RPC 原封不动封进 `/rpc`。[S13][S14]

API schema 是唯一公开契约来源，生成 client/OpenAPI；私有 SQL 行、扩展内部对象和 Runtime 实例不透出。GET 不产生模型、工具、自动恢复或迁移副作用。

### 24.2 路由覆盖

| 路由组       | 目标入口                                                             | 主要语义                                                                                                         |
| ------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 健康/服务    | `GET /health/live`、`GET /v1/server`                                 | 存活与 dataAvailability 分开                                                                                     |
| Workspace    | `GET/POST /v1/workspaces`、`GET /v1/workspaces/:id`、具名 commands   | 归属、信任、元数据；不初始化 Git/MCP                                                                             |
| Session      | `GET/POST /v1/sessions`、`GET /v1/sessions/:id/view`                 | 列表/创建/一致首屏快照                                                                                           |
| 历史         | `GET /v1/sessions/:id/messages`、`GET /v1/messages/:id/parts`        | keyset + upperSeq，有界页面                                                                                      |
| Session 命令 | `POST /v1/sessions/:id/commands`                                     | start/steer/follow-up/cancel/command.cancel/answer/resume/reconcile/fork/rewind/result.include/delete 等具名意图 |
| 回执/执行    | `GET /v1/commands/:id`、`GET /v1/runs/:id`、`GET /v1/executions/:id` | 受理、命令应用、真实完成分开                                                                                     |
| 输出/附件    | `GET /v1/executions/:id/output`、`POST/GET /v1/blobs[/:id]`          | 分块/流式，按关系授权                                                                                            |
| 变更         | `GET /v1/events`                                                     | SSE 单调游标补发                                                                                                 |
| 配置/凭据    | `GET/PATCH /v1/config/:scope`、具名凭据操作                          | ETag 字段更新，密钥不进入普通命令日志                                                                            |
| 能力管理     | tools/skills/mcp/extensions/models 目录及已有管理命令                | 按需状态，不能开放任意内部函数                                                                                   |
| 诊断/维护    | diagnostics、备份任务                                                | 脱敏，只读检查默认轻量；恢复可为离线本机维护例外                                                                 |

路由组是迁移覆盖责任，不要求凭空创造当前不存在的功能。W01 要列出每一个实际调用者；临时未完成能力明确不宣告，不能用永久 stub 当作迁移完成。

### 24.3 命令受理

依赖 core 业务身份的写请求携带稳定 commandId、kind、参数与 **expectedStoreId**（或 SDK 固定绑定的等价 Store 写入上下文），包括新建业务对象、Session 命令、扩展操作、审批/取消及 Blob 引用写入。无 Store 的 bootstrap/诊断读取不要求该字段；配置/凭据独立介质操作沿各自版本条件，不得借这些例外绕过 core 写入检查。

Server 在同一个受理/写事务内将 expectedStoreId 与 storage_meta.storeId 比较，**先核对身份，再查重或写业务事实**。缺失则 `400 expected_store_id_required`，不匹配则 `409 store_identity_mismatch`、`retryable=false`；不改库、不创建命令、不接受旧操作为新操作。内部恢复/operation 请求同样保留原来源，不能由 handler 或反序列化默认填当前 Store。[S30]

身份/来源由 Server 填入；需要 CAS 的操作同时带目标 revision，start 仍使用唯一前台约束。持久受理后返回 202 与包含 storeId/commandId 的回执；同步完成创建可返回 201。同一 Store 同 ID 同语义返回原回执；同 ID 不同内容冲突。请求断开不取消已受理工作。

SDK 为每次用户意图保存其原 expectedStoreId，网络重试不换 commandId、不自动用新 `/v1/server` 身份重绑定旧请求。发现 Store 变化时重新取只读快照、保留草稿/旧回执和未知结果提示；只有明确的新用户意图才使用新 ID 与当前 Store。自动恢复旧 operation 还必须遵守 §14.7 的原计划来源检查。读取历史可显示恢复后的原记录，但不能据此将旧写请求自动重发。

同一个 Store 查不到命令也不总能证明从未执行：删除、备份恢复、保留边界变化都需核实。跨恢复读取到旧 planned 也不是未派发证明。command.cancel 按 §8.5 引用原命令，不要求调用者已经取得 runId；`result.include` 按 §13.5 显式选入历史结果，不是运行原工具。

### 24.4 错误契约

采用固定 JSON 错误字段或标准 Problem Details 形状：code、message/detail、scope、resourceId、requestId、retryable、outcome。一个主来源生成类型与校验，不依赖字符串解析。

| HTTP/错误                                            | 处理                                                    |
| ---------------------------------------------------- | ------------------------------------------------------- |
| 400 参数无效/缺 expectedStoreId                      | 修正请求，不形成运行事实                                |
| 401/403 身份/权限失败                                | 拒绝当前操作，不停止 Service                            |
| 404 不存在/不可见                                    | 核对 profile/对象，不创建替代会话                       |
| 409 busy/CAS/ID 冲突/恢复不支持                      | 查询当前事实，不自动覆盖                                |
| 409 store_identity_mismatch / operation_unverifiable | 拒绝本次写入/推进；不得跨恢复自动改标或重试             |
| 409 cursor_ahead / context_rewound                   | 分别重取同步基线或明确重新选择输入；不自动推进游标/续轮 |
| 410 游标过期/store 已换                              | 重新取快照，不重发 mutation                             |
| 413 当前请求过大                                     | 使用附件/分页，不杀父 Run                               |
| 429 当前容量不足                                     | 有界退避，区分已受理与未受理                            |
| 503 存储/owner 不可用                                | 限定作用域；未知提交查原回执                            |

响应丢失或 500/503 不能自动解释为“没有副作用”。公共错误不含 SQL、密钥和完整模型输入；开发诊断单独授权输出。

### 24.5 鉴权与边界

默认 `127.0.0.1` 随机端口，实例级高熵 bearer 通过私有 bootstrap 管道交付，不放 URL/命令行/日志。检查 Host/Origin 和 token，不用 CORS 代替认证。Native 无 Origin 仍要认证；只读开发代理不获得可转发任意写请求的能力。

body、响应页、附件与订阅采用独立资源约束。401/413/慢连接属于请求范围，不触发 Service 总取消。安装器/离线 doctor/restore 是明确本机维护例外，不是正常 CLI 直读数据库的借口。

### 24.6 通用扩展产品通道

在既有有限核心契约中一次性增加以下通道；它们不是每个扩展都能任意注册 HTTP handler 的入口。

| 通道                                                            | 首版语义                                                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/extensions`                                            | 授权范围内已安装/装配状态、定义/版本、可用 action/query 与受支持参数描述；不触发安装或网络连接                           |
| `POST /v1/sessions/:id/commands`，`kind=extension.invoke`       | extensionId/actionId/definitionVersion/arguments + 稳定 commandId/expectedStoreId；复用受理、回执、owner、取消与错误模型 |
| `GET /v1/sessions/:id/extensions/:extensionId/queries/:queryId` | 受校验的有界查询参数与分页；只读、作用域受限、无模型/工具副作用                                                          |
| 既有 `GET /v1/commands/:id` / `/v1/executions/:id`              | 查动作与受控任务真实结果，不为每个业务创建状态轮询协议                                                                   |
| 既有 SSE                                                        | 扩展记录/公共内容的变化 envelope 或失效引用；不传内部函数或任意 JS                                                       |

实例凭据不进 URL；查询的输入参数不得承载凭据。原始查询参数太大时明确拒绝/使用已存在受授权引用，不引入无限 GET body 变体。

公共可扩展内容统一有宿主已知的 envelope：`kind=extension`、extensionId、contentType、contentVersion、summary、publicPayload、artifactRefs 与 actionRefs。未知 contentType 可通用降级；任意新扩展不扩张核心枚举。内部 JSON 需先按已注册公共投影过滤。

actionRefs 仅引用已注册动作及可见预填参数，不能携带函数、SQL 或自授权限。用户点击后仍按当时的权限、版本与输入重新校验，不能把工具输出里的 action 当自动执行命令。

HTTP schema 生成的是 envelope 与核心语义，不是把每个插件参数写进固定 OpenAPI。各扩展自己的 schema 由其发布，宿主解析并校验；不因此同步重发 Client 核心代码。有限 schema UI 支持范围需有明确错误而非静默截断。

---

## 25. SSE、快照与同步一致性

### 25.1 一个 SDK 对一个 Service 默认一条流

授权范围内对象变化共用一条 SSE，不因每个 Session/子 Agent 建一个连接。SDK 使用 fetch streaming SSE 解析，将 token 放请求头；按标准处理分块 UTF-8、多行 data、id、空行和重连。[S15]

事件是已提交事实的有界增量或失效通知。较大内容只发对象/范围引用。通知可裁剪，完整消息/Execution 不能因为通知清理消失。

### 25.2 游标

`cursor = storeId + 十进制单调序号`。storeId 在普通 Service 重启时不变，恢复/复制为新 profile 时改变。序号不复用，裁剪和 replayFloor 同事务更新。

定义 replayFloor 为已不能完整补发的最后边界，初始为 0；合法 lastAppliedCursor 的序号须 `replayFloor <= C <= lastChangeCursor`。lastChangeCursor 是已提交变更的持久高水位，与写事件同事务推进，裁剪全部通知后也不回退，不能用过滤后 MAX(cursor) 或空表 MAX=0 代替。

按 scope 过滤造成跳号正常，不能以数字不连续判断丢事件。checkpoint 只能排在此前应交付事件之后；ready 和心跳不推进 lastAppliedCursor。

### 25.3 建流算法

读取对象/初始集合的一致快照及高水位 H → 请求从 H 建流；重连则请求原 lastAppliedCursor。Server 在一个一致读取边界获取授权范围、storeId、replayFloor 与当前**持久全局高水位** H0，验证请求 C 后才发无 id 的 ready，并从 C 向后扫描。

| 校验                                               | 处理                                                                                   |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Store 不同                                         | 410/reset，重新获取快照；不重发 mutation                                               |
| C 格式非法、负数或超出所支持的 SQLite 正 64 位范围 | 400；JSON 十进制字符串先无损解析，不能经过 Number 舍入或溢出                           |
| C < replayFloor                                    | 410/reset，重新取快照                                                                  |
| C > H0（未来游标）                                 | `409 cursor_ahead`；不得发 ready、钳制为 H0 后假装原游标已应用，也不得等库追上错误游标 |
| replayFloor <= C <= H0                             | 正常补发/实时扫描；按 scope 过滤后的跳号合法，不要求 C 对应一条该 scope 的可见事件     |

初始空 Store 的 C/H0=0 合法；边界采用十进制字符串/BigInt，最大正值 `9223372036854775807`。实际序号耗尽时明确拒绝后续分配，不回绕或复用。快照 H 之后的新写入会使检查时 H0 >= H，因此合法快照与并发写入不会因为使用过期内存水位误被判未来游标。

内存总线只唤醒数据库扫描，不能在“先查询后订阅”之间漏事件。补发/实时阶段始终使用同一个 scanCursor；replayFloor 越过它时 reset/关闭流，要求重取快照。验证失败只影响当前流，不关闭 Service 或任务；连接建立不等于已同步完成，SDK 不能在越界游标被拒绝后仍宣称已同步。

### 25.4 全局流与单页快照不能混淆

SDK 的全局 lastAppliedCursor 只能在已处理该订阅范围全部先行事件后推进。用户切换到一个 Session 得到较新 snapshotCursor H，**不能直接把整条全局流游标改成 H**，否则会跳过其他 Session 的变化。

单页快照拥有自己的对象水位；全局流继续原游标，按对象 revision 合并/忽略已包含更新。订阅 scope 真正变化时使用新的 scope checkpoint/补发基线，不能把旧 scope 的游标无条件当成新 scope 的完整状态。

### 25.5 慢消费者与恢复

每订阅及全 Service 都有字节预算。队列超限只 reset/关闭该流，Runtime 不等待它。网络故障使用带抖动退避；认证失败不无限快速重连。应用事件失败不提前推进游标，而是重读相关对象或快照。

未知通知类型不直接中断所有会话：可记录诊断并重读受影响对象；无法确定其语义时重新同步，而不是假装已应用关键变化。

### 25.6 Bun/Hono 的实际处理

仅对已认证 SSE 请求禁用该请求的空闲超时，保留心跳；普通 HTTP 超时不作为 Run 总时长。已经开始的流无法靠普通错误 handler 重写整个响应，因此 SSE 自身负责 catch/finally 与订阅释放。[S13][S14]

长流不能使用聚合整个 body 的压缩/中间件。停机主动结束 SSE，不先等待永不结束的流再关闭 Server。

---

## 26. CLI/TUI/Desktop/Web 迁移

### 26.1 `client` 的统一责任

提供 createSession/getView/listMessages/startRun/steer/followUp/cancelCommand/cancelRun/cancelExecution/cancelSession/answer/resume/reconcile/fork/rewind/includeResult/getCommand/observe 等具名方法。

客户端掌握网络状态和命令结果是否未知，不裁定任务成功。`disposeNetwork()` 与“停止自己拥有的 Service”分开。一个 UI 组件卸载不能调用后者。

SDK 在 §27.1 的连接准入通过后使用受核对的目标上下文；重新建立连接时复核目标和接口支持范围。SDK 保存每个写意图的 expectedStoreId 与原回执；Store 改变后只重新同步读取，不自动跨库重试。只有 commandId 的 202 也可精确 cancelCommand；不得回退成取消当前活动 Run 或 cancelSession。子审批显示同一权威 Interaction 的父投影，回答带准确目标/revision；Rewind 后旧结果显示“历史结果，未纳入当前上下文”，显式纳入才调用 includeResult。

### 26.2 Desktop

renderer→context-isolated preload→main→HTTP client。main 保管实例凭据、配套进程、一条事件流与私有草稿；限制 IPC sender 和方法。遵循 Electron 的最小暴露原则，但不把 preload 本身当作完整安全保证。[S16]

切换会话创建 viewGeneration，旧响应可合并进对象缓存但不能覆盖当前选择。旧请求错误不能触发 Service shutdown。列表摘要、消息分页、执行状态和输出懒加载；不将整个历史或整张 RuntimeState 发到每个窗口。

HTTP 页面和 IPC 批次各自分块。单批过大只拒绝/拆分该批，不重复“1 MiB 超限→杀配套 Service→取消全部 Run”的链路。

### 26.3 TUI/CLI

保留现有终端交互和命令体验，换成统一 SDK。输入、流显示、审批、取消、后台任务列表/停止、手动压缩、历史选择、恢复/Fork 等逐项映射。

非交互 CLI 明确打印命令已受理与最终 Run 结果，退出码表达成功/失败/用户中断，不能以 HTTP 202 当成功完成。Ctrl+C 在界面内取消当前操作；真正进程退出触发配套停机，不误取消其他 Service。

发送 start/follow-up 后尚未得到 runId 时，Ctrl+C 以原 commandId 请求精确取消并显示受理/确认区别；不因当前列表出现另一个活动 Run 而转移取消目标。若用户真正退出 CLI 配套进程，仍需单独说明进程退出的清理范围，不能与该精确取消混为一谈。

### 26.4 Web

保持本地只读开发端，默认 development profile。代理持有 token，仅白名单 GET/SSE；浏览器不能拿到 Native bearer 或任意 URL 代理。HMR WebSocket 不是 Agent 业务备用协议。

### 26.5 扩展 UI

`ui` 提供按 kind 注册的 renderer 与通用未知内容展示。服务端仅发送数据描述和附件引用，不能借 SSE 注入任意前端 JS。前端扩展代码需要自己的可信安装入口；未安装 renderer 不影响 Agent 执行和原始记录保存。

工具结果中的 HTML/链接/文件引用按展示安全处理，不自动执行脚本、打开任意本机资源或触发命令。

### 26.6 业务视图与运行事实

可保留目前已有的折叠过程、工具详情、后台摘要、模型/推理强度选择和错误面板。此次不同时重做产品视觉范式。Workspace 上层任务/Review 引用 Session/Run，不将会话组件生命周期当作任务生命周期。

### 26.7 首条完整功能的客户端验收

mini-review 的通用入口应完成：选定 Session → 发起已注册动作 → 看到 Command/Job 状态 → 查询已保存结果 → 通用文本/表格展示 → 标记或明确重新运行。动作不依赖模型“猜测应该使用哪个工具”，查询不产生新模型费用。

P2 先用薄 CLI/Desktop 入口验证真实 HTTP/SSE 和 generic view。P5 再迁移完整现有交互，不能要求 P2 先造出全部设置页面或新 Workspace Dashboard。

缺专用 renderer 时保留摘要、Artifact、已支持的通用表单/动作；复杂未知输入给出明确不可用原因。Web 仍只读，即使扩展声明动作也不获得写代理；无动作按钮不等于 Service 动作不存在。

视图模型只依赖公开投影。不得为 mini-review 在 Client、Service 或核心数据层添加业务专用方法，再称其为“扩展成功”。允许在扩展自己的独立前端资源中增加专用呈现，需保留通用退化路径。

---

## 27. Service 启动、诊断与停止

### 27.1 启动

选定发行包/profile→建立私有 bootstrap 与父存活信号→启动 Service→解析核心资源→打开 Store 或记录局部不可用→创建 Runtime/装配定义→绑定 HTTP→返回 endpoint、实例、build、API major/capabilities、规范化 profile 身份、dataAvailability、token→launcher/Client 核对本次连接→开放相应业务访问。

在读取业务对象、提交业务写入或建立 SSE 订阅前，launcher/Client 使用启动前已确定的发行选择、规范化 data-root/profile 和客户端必需 API 范围核对响应；预期不能由 bootstrap 响应反向生成。规范化 profile 身份沿用 §18.1 的解析，不只比较可能重名的 profile 显示名。配套 Service 的实例与 build 绑定本次私有启动通道和选定制品；既有 `/v1/server` 可提供经认证的身份/兼容读取，HTTP endpoint 与 bootstrap 必须指向同一实例和 profile。显式连接其他 Service 时仍核对明确目标和接口范围，同 profile 的兼容 Service 不要求 build 全相同。

目标身份不匹配、API major 不兼容或缺少客户端必需 capability 时，返回限定于该启动/连接的结构化错误并禁止业务访问；保留用户选择、草稿和已确认事实，不自动更换后端或切到空 profile。只清理本次启动拥有的资源，不取消其他 Service 的工作。可选 capability 缺失按功能局部不可用，不把所有模型/扩展装配当连接前置条件；dataAvailability 不可用时仍保留安全身份读取与诊断，不伪造空业务列表。

重新建立网络连接时重新核对目标与接口支持范围；合法配套重启通过新的私有 bootstrap 绑定实例，不沿用失效 token，也不改变已保存写意图的 expectedStoreId。核对由既有 launcher/Client 完成一次连接准入，不新增启动 Manager、全局 Agent 门禁或每业务请求的全量检查。Store 写入身份检查仍在自己的写事务内生效，不能被连接准入替代。

bootstrap 仅交换启动/认证/生命周期信息，不继续承载业务 RPC。日志独立 stderr，不混在 bootstrap 中。扩展定义注册可以在启动发生，网络连接/工作区扫描按需发生。

### 27.2 就绪语义

HTTP 可诊断与数据可用分开。数据库损坏时仍可提供安全诊断，但会话列表不能假装为空。Provider、MCP、Git、所有历史完整性检查都不是 ready 的必要条件。

端口绑定/基础进程失败属于启动失败，清理本次已创建资源；可选能力失败显示 unavailable，不关闭整个服务。

### 27.3 运行中

HTTP/SSE 断线不等于父退出。父进程真实死亡使用独立 EOF/可靠 OS 信号，不以闲置时间或心跳判死。

Service 意外退出后客户端保持最后已确认事实并显示失联；用户可以重启，重建网络不自动重做旧工具。没有足够证据时运行状态显示未知/待核实，不伪装已成功或已取消。

### 27.4 有序停机

标记 draining，拒绝新工作但保留查询/取消/结算→停止或限期退出 SSE→取消本实例执行组→记录终态/未知、刷新输出→停 pump/observer→关闭扩展和模型/进程资源→排空并关闭 DB Worker→释放锁→关闭 HTTP/退出。

Bun Server 默认停止会等待在途请求，故必须主动收束长流。[S13] 强制停机仅用于明确退出、父死亡或真实不可恢复故障，不用于惩罚某个超限响应。

---

## 28. 构建、安装、发行与版本选择

### 28.1 依赖整理

运行依赖放到实际使用的包；根只放开发/构建协调依赖。Client/UI 发布产物不能包含 SQLite/native/模型服务实现。Agent 根入口 import 不打开资源。native runner、worker、Skill 内置资源、MCP 客户端和模型适配所需资产必须纳入打包清单。

构建以明确 exports 和生成制品验证为准，不依赖源码目录相对路径在安装后仍存在。平台目标分别锁定 Bun/依赖版本，记录实际 SQLite 引擎；重构初期不同时追逐所有依赖 latest。

### 28.2 两种发行包

终端包 = CLI/TUI + Service + 必要资源。Desktop 包 = Desktop + 同一个终端包。CLI 启动配套 Service 使用发行包内的固定位置，不通过全局 PATH 寻找另一版本后端。

| 安装/启动情形               | 行为                                           |
| --------------------------- | ---------------------------------------------- |
| 仅独立 CLI                  | 使用用户安装/固定的版本                        |
| Desktop 已完成 CLI 集成     | 标准入口优先注册的 Desktop 内置终端包          |
| Desktop 未运行              | 内置 CLI 仍可独立运行，不要求打开桌面窗口      |
| 显式二进制路径/项目固定版本 | 尊重显式选择，不悄悄重定向                     |
| Desktop 卸载                | 独立 CLI 仍存在则恢复标准入口；不删除核心数据  |
| Desktop 安装损坏            | 报告并允许明确修复/切换，不静默隐藏损坏        |
| 用户降级到不兼容旧版        | 拒绝危险写入，说明已选版本与数据范围，不切空库 |

PATH/alias/shell cache 需要真实集成测试，不能只更新一个注册文件就声称所有终端都已使用新版本。

### 28.3 更新

运行进程固定启动时制品，更新安装到独立候选目录，验证后切换未来启动指针；活动依赖不覆盖。若平台必须原地替换，必须等待使用权释放，不能强杀运行任务。

Desktop 内置终端包不单独自更新，不改写 npm/Homebrew 管理目录。安装器的使用/替换协调只保护制品，不成为每次业务请求的门禁。三平台验证签名、权限、路径、资源定位和卸载行为。

### 28.4 扩展的独立制品测试

构建一个只依赖公开 SDK 的独立工程，使用真实 exports 与打包后的宿主/扩展，不利用源码 workspace alias。测试其声明的依赖和资源均在制品中，移出源码树后仍可调用、等待、取消、查询和读取历史。

支持本地目录或明确固定版本包不等于建设 Plugin System。扩展的更新替换在途代码前遵守引用 drain；无需每次更新都重发宿主，但不支持的 API 范围要明确拒绝并保持其他功能可用。

第三方测试默认复用项目锁定的依赖或本地制品，不静默安装最新版本、执行仓库文档安装命令或向外提交凭据。独立制品缺少依赖时报告打包问题，不修改全局 PATH 或根依赖来掩盖它。

---

## 29. 旧代码归属、删除与功能保真

### 29.1 初始模块映射

| 当前区域                                   | 目标                                              | 处理原则                                               |
| ------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------ |
| `packages/agent-kernel`                    | `agent/loop`、`session`、`execution` 的局部纯规则 | 不搬整份根 State/reducer/event union；业务策略成为扩展 |
| `packages/runtime-host`                    | `agent/session`、`execution`、`storage/port`      | 保留必要 owner/取消/恢复思想，合并转发链               |
| `runtime-contract` / `runtime-protocol`    | 领域类型 + HTTP schema/生成 DTO                   | 拆回职责 owner，不重新命名为 common/contracts          |
| `runtime-spi`                              | `agent/extensions` 与 `ai` 接口                   | 缩为实际被消费的能力，不保留所有历史入口               |
| `builtin-runtime/model`                    | `ai` + `agent/context`                            | 模型协议与上下文策略分开                               |
| `builtin-runtime` 其他能力                 | `agent/tools` / `skills` / `mcp` / `platform`     | 按动作能力归属，不按 Agent 业务类别                    |
| `runtime-storage-sqlite`                   | `agent/storage` 新基线                            | 可复用底层可靠性经验；旧 Store/State 链不搬入          |
| `runtime-server` + `apps/kite-service`     | `apps/service` + Agent 实际所有者模块             | HTTP 薄适配；循环与任务管理移入 agent                  |
| `runtime-client` / `agent-api-client` 等   | `client`                                          | 单一 HTTP 客户端，删除旧传输 fallback                  |
| `kite-local-runtime`                       | 私有 launcher/安装器                              | 只保留引导与进程生命周期，不保留业务 carrier           |
| `kite-app-contract` / `agent-api-contract` | API schema + client generated                     | 合并平行契约，维护管理入口                             |
| `kite-client-ui`                           | `ui`                                              | 保留组件，移除内部状态依赖                             |
| `apps/kite-cli` / Desktop / Web            | 对应新 apps 目录                                  | 先行为切换，再目录清理，防止大批重命名掩盖语义变更     |
| `native/` / release scripts                | 平台执行与发行支持                                | 验证后复用，不因为“极简”删除必要清理/隔离              |

### 29.2 已知需要重点收敛的路径

`runtime-host/src/kernel-adapter/session.ts`、`apps/kite-service/src/bootstrap/runtime/RuntimeSessionCoordinator.ts`、`turn-coordinator.ts`、`state-runner.ts` 涉及执行和状态协调，按新边界重新归属，而不是再写一个 adapter 把整套旧引擎包起来。[S10K]

`agent-kernel/src/effect-admission.ts` 中针对具体工具的并发分支应转为通用执行身份和资源声明。旧预算、精确 State epoch、固定事件序号证明等不能继续成为新数据模型的运行前提。

### 29.3 全功能覆盖记录

每个当前功能必须有一行：功能/用户入口、旧调用点、当前可观察行为、新模块/API、关键事务、取消/恢复语义、相关平台、测试 ID、处理结论（保留/修正/明确退役）。

至少覆盖任务发起、历史/切换、审批/问题、计划审核、运行中引导、后台列表/停止、模型与推理设置、压缩、上下文查看、导出、恢复/Fork、MCP、Skills、凭据、沙箱、诊断和实际发行入口。当前手册明确不同客户端能力并不相同，不能把缺少某个 UI 入口当作必须新增功能。[S3]

### 29.4 保真不是保留错误机制

旧实现是产品行为和平台经验的来源，不是所有不变量的永恒规范。明确退役的隐式累计预算、传输超限杀 Service、业务类别分支和旧 State 兼容链不做等价复现；为替代行为编写新测试。

不能因为旧测试断言特定内部类/事件数量就恢复错误结构。行为测试迁移，过时结构测试删除并说明对应新证据。不能通过删失败测试冒充完成。

### 29.5 功能映射数据与迁移规则

W01 维护一份 `docs/plans/unified-agent-refactor-v1-capabilities.tsv` 或等价 JSON，格式由实现选一种，不同时手写多份副本。至少包含：

```text
capability_id, user_entry, client_scope, old_call_paths,
observed_behavior, target_owner, public_api, transaction_boundary,
cancel_scope, recovery_behavior, extension_point, platform,
behavior_change, test_ids, legacy_retirement, status, evidence
```

按实际代码与手册覆盖：创建/输入/流/完成、历史/切换/删除、引导/follow-up、审批/问题/计划审核、后台 Shell/子 Agent/停止/结果交付、模型和推理设置、Context/压缩/Fork/Rewind/导出、Skills/MCP/配置/凭据、沙箱/诊断、进程/发行/更新与私有草稿。

不能把原客户端没有提供的入口自动视为本次新增需求；明确退役的隐式预算、旧 State 证明链和传输超限杀 Service 不做错误行为保真。

旧代码迁移分类固定为四种：复用叶子实现；按同一用户行为重建公共路径；有明确理由的行为修正；明确退役。无论哪种，必须能追溯原调用与新测试。借用旧模型/文件算法可以，但新运行不能依赖整套 legacy 引擎。

### 29.6 关键旧路径的退役条件

| 旧区域                                           | 退役条件                                                             |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| `agent-kernel` 的具体工具并发/预算/大 State 规则 | 新普通/嵌套/后台执行测试通过，生产路径不再导入这些规则               |
| Host/Service 多级会话与 turn/state coordinator   | 相应动作已走单一 Session/Execution 公共应用接口，取消/恢复有替代证据 |
| 旧 Store/State writer 与恢复 epoch               | 新 profile 只用业务记录；旧文件保留，正式新入口没有旧 writer         |
| 旧 RPC/carrier/多套 Client                       | 客户端经 HTTP/SSE 完成全部实际覆盖；正式产物无 fallback              |
| Desktop 帧异常→Service close 链                  | 请求/订阅过大仅局部处理；真实多会话回归通过                          |
| 默认能力的内部特权接口                           | 同能力作为外部制品通过 E04；内部字段入口没有正式消费者               |

不是每删一个类就算进度；替代行为、消费者与制品证据齐全才可标记退役。保留平台必须的清理与隔离，不为“代码量下降”删除它们。

---

## 30. 实施顺序、首条闭环与阶段退出

### 30.1 实施主线

```text
P0 基线/行为覆盖 + 最小公开契约 + 平台风险试验
  ↓
P1 外部工具 + 统一执行 + 新 Store + 唯一 Loop + 重启查回
  ↓
P2 HTTP/SSE + 扩展动作/查询 + 薄客户端 + 双 Service 基础交接
  ↓
P3 真实 Shell/子 Agent + 复杂取消/恢复 + 延迟任务与完整扩展闭环
  ↓
P4 扩展组合/升级/删除 + Skills/MCP + Context/Fork + 未见样本
  ↓
P5 全部现有客户端与管理能力迁移
  ↓
P6 迁移/备份/发行/平台资格 + 旧路径删除
  ↓
P7 正式切换 + 新基线兼容责任与演进测试固定
```

数据最小事务先行、HTTP 紧随；复杂内置能力迁移前必须已有可用的公共执行契约。版本 fixture、锁/进程试验、发行资源定位从 P0/P1 开始，P6 不作为第一次考虑平台和数据安全的阶段。

### 30.2 每阶段的真实交付

| 阶段 | 主要工作包切片                              | 最小交付与退出证据                                                                                                                          |
| ---- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| P0   | W01、W02、W15-A、W11-A 起步                 | 实际 baseline/能力映射；可构建的小 exports；禁止依赖检查；counted-tool 独立工程能编译；平台风险有实测或未验证记录                           |
| P1   | W03、W04、W05-A、W10-A、W06；W12/W19-A 基础 | 外部工具真实经过执行入口、SQLite、Loop；重启查回原结果；模型/工具派发失败注入；无 HTTP/旧引擎依赖                                           |
| P2   | W07、W08、W05-B、W15-B、W14-A、W18-A        | 真 HTTP/SSE；mini-review 动作/状态/查询/通用展示；双 Service 正常交接；断线和视图切换不取消；最小性能报告                                   |
| P3   | W09、W10-B、W11-B、W13、W14-B 起步          | 真实 Shell/child Agent、附加输入/审批/等待/取消；deferred-job 与 operation 崩溃窗口；完成但父未消费；存储故障可停止；mini-review 子调用闭环 |
| P4   | W14-B、W15-C、W16、W17                      | Skills/MCP 同路；Context/压缩/Fork 兼容；多个扩展组合、卸载、旧版本与新宿主；未见样本首次核心冻结接入                                       |
| P5   | W18-B、W12 完整覆盖                         | TUI/Desktop 所有既有能力迁移、草稿/配置/凭据；Web 仍只读；无功能被永久 stub 替代                                                            |
| P6   | W19-B、W20 集成                             | 真制品升级/降级/恢复、长时故障负载、三平台分别资格、旧路径退役、客户端依赖独立                                                              |
| P7   | W20 发布收束                                | T/E 适用矩阵有证据；新基线发布；旧 active 方案归档；已发布扩展和数据 fixture 固定                                                           |

阶段退出只约束相应交付，不把所有平台、全部发行与完整插件能力作为 P1 的前置。任一测试失败以行为和证据报告，不能只增加绕过开关；不受影响切片可继续，但不可将未完成依赖宣布完成。

R01—R10 的 P1/P2 是审查优先级，不等同于这里的实施阶段编号。相应前置条件从首次接通相关路径时生效：取消/派发在最小执行切片验证，Store 写入身份在 HTTP/operation 接通时验证，恢复目录竞争用 W11-A/W19-A 早期 fixture 验证。完整三平台制品结果可在 P6 收束，但不能先上线无约束的旧命令恢复、子审批或 Rewind，再以“后续阶段补测试”豁免。

### 30.2.1 当前 Native Skills 消费者迁移

2026-10-07 当前 Native 公开目录消费者已实施并取得本机 macOS 实际窗口资格：旧 Desktop 的只读 Skills 分类展示名称、描述、来源和可用状态，正式 Native 已接入默认 Service 的可信配置目录与公共 Client。当前默认发现范围仍由 Service 配置决定；这次入口迁移不恢复旧 home 扫描或将配置来源当作执行授权，完整 Skills/Workflow 能力仍按映射核对。

Main 从实际选中 Session 取得 Workspace，封存 attach generation、view selection、Store、Session、Workspace 与 observation epoch。每次独立读取使用一个 read ID，只经封闭 open/next/close IPC 传输公开的有限目录页；Main 保存原 revision 和 afterId，关闭或作用域变化中止所属 GET，不提交业务取消。renderer 穷尽同 revision 的所有页后才发布完整目录，无总项目截断；刷新失败保留同作用域的已知事实并说明未更新，真实 available-empty 与 unavailable 分别显示。有限来源分类从已准入的配置位置导出，不传路径、正文、凭据或任意配置；旧来源缺该字段明确未记录。

已运行验收覆盖原公共 HTTP 的来源分类与局部状态、Main/IPC 准入和迟到读取、实际 DOM 的完整分页及切换/关闭；搬迁、删除构建源后的默认 Native 窗口验证了 306 项完整目录、不同 Workspace、冷重启和零 Run/Execution。当前原完整默认 598 文件/475 任务全部通过，正常类型/制品/文档/边界门禁保持；准确范围及原失败见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07正式-native-只读-skills-目录与阶段收束)。当前负责说明见 [Desktop](../../apps/desktop/README.md)、[Service](../../apps/service/README.md)、[Client](../../packages/client/README.md)，设计理由另记 [Native Skills 决定](../../.agents/notes/implemented/architecture/2026-10-07-native-readonly-skill-catalogue.md)。

当前 Native 后台 Job 输出、长会话当前投影及同原 Store 跨会话后台总览的交付与证据见下节。总览已迁移到公开完整目录，原父／child Run、非选中完整读取、准确停止和冷 GET 保持各自身份；恢复为新 Store 的旧来源历史已按 §30.2.4 验收，本机 Terminal 真实代码回退按 §30.2.5 验收。下表保留退出依赖：macOS默认宿主Shell与正式持续负载组件已按§30.2.12取得资格，Native真实Chrome/default OS Vault四Auth按§30.2.13通过；支持范围的其余维护恢复、完整资源/发布、§35/T/E、三平台与兼容制品／新链路数据资格仍须分别齐全后才能最终退役旧路径。当前选中会话的有限投影不承担完整后台目录。不能以静态入口已切换、有限组件或原完整默认通过替代全部退出证据。

| 依赖顺序与入口 | 完整行为和退出验收 |
| --- | --- |
| 1．正式 Native MCP 设置／真实 Chrome 登录 | 本机macOS四项固定Auth、准确取消、默认OS Vault及原身份冷查回已通过，见§30.2.13；真实浏览器、凭据和所属进程证据分别保持，其他平台和整片独立审查尚未取得。 |
| 2．默认 CLI/TUI/Native 的普通开发Shell／Job | 装配具普通开发FS/network边界且可靠监管全部子树的后端；实际默认新producer、完整保存输出、准确停止与empty证明、宿主退出及持续负载资格齐全，不以PGID或deny-fork替代。 |
| 3．正式制品切换与旧路径退役 | 支持范围的其余维护恢复、完整§35与适用T/E、三平台和已发布旧样本分别取得真实证据，再验证正式调用者独立并最终退役历史旧路径；已闭合的恢复后台消费者、本机Terminal/Native代码组合及Profile MCP配置恢复见§30.2.4／30.2.5／30.2.6／30.2.7；Linux 当前 Terminal 有限安装维护链见§30.2.8，原生 CI 等剩余资格仍保留。 |

2026-10-07 用户已确认普通 Shell 保留 macOS 宿主工具链与广泛只读宿主视图，不将 Linux 容器设为默认。Docker 已取得可运行的独立 Linux 测试环境，但该环境不接入产品 Shell。有限原语核对发现当前 SDK 明示 NOTE_TRACK/NOTE_CHILD 自 macOS 10.5 不再支持；[XNU coalition syscall](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/sys_coalition.c)的管理要求 privileged coalition，终止请求等待自行清空且允许现有成员继续 fork，不提供本轮所需整树强制停止证据。这只界定本轮候选原语，默认宿主 Shell 的完整后代树、FS/network、输出及正式负载阻塞仍保持，不能据此宣布所有 macOS 实现方案不可行。

### 30.2.2 当前 Native Job 完整已保存输出消费者

当前消费者已实施；产品入口为正式 Native 的 Runtime logs「已保存执行」中准确 kind=job 的详情，提供主动读取、显式刷新与关闭。读取全部已保存 stdout/stderr/progress 及缺口事实，固定首次 highWaterSeq；这里的完整不承诺恢复 producer 或 Store 已丢弃的字节，也不推导 Job 成功、实际停止或默认 Shell 可用。

Main 在任何 GET 前同步核原 viewSelection/historyEpoch 并登记 read ID，从实际选中 Session/Workspace/Store 和 Job 取得身份；fresh Execution 核原 id/session/origin Store/kind，每页前后复核原 Service。有限 open/next/close IPC 不接任意路径、HTTP、Store、Session、游标或执行 authority。首页固定 H，后页固定 upperSeq=H，BigInt 取 max(throughSeq) 续读；原 stdout/stderr/progress、允许跨 stream 重叠的 gap、NULL droppedBytes 均保留。公共 Client 纯校验由 Native 与既有 Web 完整读取复用，保持公共响应允许新增字段。

renderer 只有覆盖全部 H 后才发布完整内容，不设总页数截断；不完整、非推进、错误身份或作用域变化使本读取失败。同作用域刷新失败保上次完整事实并标未更新，真实 H=0 为空输出。关闭、刷新、切换、观察 reset 与断线只释放所属 GET，零取消/重放；冷重新打开只读原持久结果，不重建 JobHandle。

本片验收按三层有限范围推进：纯覆盖规则、Main/IPC 与实际 DOM；明确 opt-in 的真实 Shell Job stdout/stderr 多页与正常停止持久化；搬迁并删除构建源后的默认 Native/Service 读取同一原 Store，关闭重开、不同会话、正常所属 Service 退出与冷重启保持原输出，Provider/业务 POST/Run/Execution 不增长。首两层不替代实际窗口；默认只读窗口不证明默认新 Shell Job 生产或其他平台。最终有限范围7文件34pass/293assert/0，原完整默认602文件/476任务全部通过；准确逐行 gap DOM 断言在该完整图中实际执行，359原记录覆盖固定H420，普通退出后的原cursor457保持。强制门禁保持，原失败保留；工具线程容量拒绝fresh reviewer，本片尚无当前diff独立审查结果。实际负责见 [Native owner](../../apps/desktop/docs/background.md#native-job-完整已保存输出)、[公共覆盖](../../packages/client/README.md#完整已保存-job-输出覆盖)与[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07正式-native-job-完整已保存输出)，取舍见 [Native 输出决定](../../.agents/notes/implemented/architecture/2026-10-07-native-saved-job-output-reader.md)。

### 30.2.3 长会话当前工作投影

当前公共 `getView` 已修复 lifetime前200个 Run/Execution 隐藏新工作的问题。Store 在原只读事务中分别取同 Session 最近200个身份，加全部 active Run及原 `planned/dispatching/running/outcome_unknown` Execution，去重后按原 rowid 顺序返回。较早 live Job 与当前 Run/Model 同时保留；原unknown即使另有核实证明，也不在显示查询中改写。读取不推进通知水位、派发、取消或恢复资格，完整消息与输出继续使用各自公开读取合同。

公开 Runtime/HTTP/Client 的真实有限回归先创建一个原 detached Job，再完成205轮模型执行并保持第206轮派发中；原 first200 查询实际遗漏当前 Run，修复后公开视图与便携 Desktop controller 同时保原 Run/Model/Job。准确取消当前 Run后旧 Job仍running，原调用计数、Job启动数和只读游标保持。当前有限7文件38pass/549assert/0，正常Root及八workspace类型、八workspace构建、API和依赖边界通过；未参与实现的新 Agent 对本次 SQL/测试及消费者进行独立只读审查，未发现必要修改。首次原完整默认603文件/477任务真实失败于Provider fixture观测抢占，原红保留；仅5行实际模型读取同步后，原Provider1pass/190assert/0与独立审查通过，生产读取和原断言／期限保持。第二次原完整图603文件/477任务全部通过，actualexit0/drain848.510s，4055regular与Git前后一致；新增长会话和原Provider／Native输出均在该完整图中通过，准确范围见进度。

这次修复解决完整当前工作显示的已证实前置错误，没有新增完整 Run/Execution 历史分页或跨会话后台目录，实际验收也不外推真实 Electron/PTY、冷恢复或三平台窗口。本片完成时正式 Native 仍从当前选中会话的 `selection.executions` 显示执行；后续[完整后台总览](#3024-正式-native-跨会话后台总览实施边界)使用独立公开目录与原身份门禁，不能从逐会话有限 `getView` 拼成完整资格。负责合同见[Store owner](../../packages/agent/src/storage/README.md#当前会话视图)，持久取舍见[当前工作决定](../../.agents/notes/implemented/bug-fix/2026-10-07-current-session-view-keeps-unsettled-work.md)，准确执行与当时四项退出缺口见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07长会话当前工作投影)。

### 30.2.4 正式 Native 跨会话后台总览实施边界

当前消费者已实施，以此前 §30.2.1 的第三项完整用户入口为交付单位：公开目录覆盖原主体根会话树内的全部当前来源 Job 及准确恢复根内的旧来源历史，包括 child/task carrier 与子会话中的 Job；按持久 Execution rowid 固定上界，跨页观察水位变化时整份重读。目录保留原 Store、会话／根／工作区、执行来源与父子关系，原父 Run、准确 child Run 和结果接纳分别显示，有限 getView 不作为完整目录来源。

实施按公共 Store／Runtime／HTTP／Client 目录、Main 的独立总览观察与原读取／取消门禁、正式 renderer 总览顺序整合。Main 只接受已登记观察中的准确对象，停止前新鲜核原对象并复用既有 durable caller；普通 caller 的选中根作用域不放宽。完整保存输出复用既有固定 H 覆盖，child 日志核原 carrier／父链与根血缘、固定消息上界并读取完整原 Model 正文。选择变化不取消后台执行；close/reset/断线只释放所属 GET。

必要验收覆盖超过单页及200条历史的完整目录、主体和血缘过滤、跨页变更重读、非选中原输出与子日志、多个原任务的准确单目标停止和冷重新打开零启动／零重放。有限8文件37pass/283assert/0；实际搬迁并删除构建源的默认 Native 窗口1pass/18条Bun断言及driver断言通过，252000B完整子正文、原父 waiting_execution、H=1准确task进度、一次原停止／其他任务继续、冷Provider9／cursor150／全部Run和Execution保持、两Service普通退出均实际核对。未参与实现的新Agent独立只读审查无必要修改。当前原完整默认608文件/482任务全部通过，actual0/drain861.018s、4068regular/Git前后一致；最新窗口45879ms通过，正常类型/八workspace构建和强制门禁保持。准确版本、失败保留和最终结果归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07正式-native-跨会话后台总览)。上述上轮证据属于同原Store版本；本轮恢复历史消费者已按下文实施、实际新Store窗口通过，完整阶段证据归进度。默认可信Shell producer、真实Auth、支持范围三平台／§35/T/E与旧路径最终退役保持未完成，37能力仍partial、wholeV13=false。当前合同见[Native owner](../../apps/desktop/docs/background.md#native-跨会话后台总览)，取舍见[implemented决定](../../.agents/notes/implemented/architecture/2026-10-07-native-background-overview.md)。

本轮已补齐上述总览的恢复历史读取：公开物理 backup／restore 从 A 生成 B，当前准入与快照仍为 B，原 Job／Command／Run／child 与输出出处保持 A。只在准确已恢复根会话及真实来源／root-work／child-start 血缘内接纳旧来源；重复恢复也须保留期间新 B 工作的原出处。Native Main 同时固定当前连接与原执行来源，完整输出／子消息及 ModelOutput 沿现有 GET 读取，历史项明确显示只读。底层取消在任何写入前核目标及扩展范围属于当前 Store，不能因新取消命令而修改旧执行；当前 B 工作仍按原明确停止入口控制。

已执行的同一公开恢复 fixture 证明完整目录、原输出／子轮次、历史取消零写入及当前工作正常控制，既有源码外默认 Native 窗口的 cold 阶段已改为真实恢复后的新 Store，1pass／27Bun断言及实际driver断言通过。读取前后的 Provider、cursor、Session／Run／Execution 和物理 HTTP 方法必须保持只读；恢复本身的合法保守状态变更单独作 cold 基线。该范围仍不包括诊断 SessionLog 的 replayFloor 重放、新 producer 或其他平台；完整子日志指现有固定消息上界的子会话消息与完整 ModelOutput。阶段收束原完整608文件／482任务全部通过，actual0／857.470s、4068regular／Git前后一致，原恢复窗口47774ms再次通过，制品digest同有限窗口。类型／八workspacebuild／API与文档／边界门禁通过；完整证据归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07恢复后的正式-native-后台历史)，沿已有本地提交授权交付。

### 30.2.5 Terminal 真实代码升级与冷回退

当前已实施 §35 新基线兼容代码回退的本机 Terminal 用户链路。固定历史提交 `3140fe6d37131050033c66ffd9637fe7cd967da9` 使用其原 builder，当前代码另建完整候选；保持相同 productVersion、锁输入与 format=1 SQL 基线，核实际 Agent 字节不同。旧源码在运行前删除，两候选归档搬迁并删除原输出；通过实际安装 CLI/daemon 完成 A任务→升级B新任务→正常停止→回退A冷读B新数据并继续同原会话→切换B冷读全部原记录→正常停止与卸载。

已执行原 isolated 作业1pass/335assert/0，原 Store和三条原 Command/Run/Model 身份、352041 UTF-8 字节完整正文及其hash/ref保持，回退后的新模型实际收到B全文。冷GET零Provider增量、只读Store游标不增长，四实例准确普通退出及全部候选EX通过，卸载保数据库inode/完整bytes/配置，回退未恢复数据。当前原完整默认609文件／483作业全部通过，actual0／正常drain902.586s，4071regular／Git前后保持；本片原图129396ms通过、同候选digest及全部收尾断言。Root及八workspace类型／八workspacebuild和强制门禁通过，fresh独立只读审查无必要代码修改；文档复核要求准确区分同步前后门禁，最终交付前另核新证据。当前负责范围见[Terminal owner](../../apps/cli/docs/terminal-release.md#验证边界)，原失败、独立审查及阶段完整回归归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07terminal-真实代码升级与冷回退)。

这是本地两个真实代码候选的兼容资格；已发布旧制品／T029、Native跨代码冷回退、其他平台和全部§35/T/E未因此完成。当前优先退出依赖仍为真实Chrome/default OS Vault四Auth人工接管、默认可信普通开发Shell与新Job producer／正式持续负载、支持范围内其余维护恢复及制品兼容／三平台，齐全后才能最终退役旧路径。37能力仍partial、wholeV13=false。

### 30.2.6 Profile MCP 配置备份恢复

当前已实施支持范围内的 Profile MCP 原配置恢复入口。Agent maintenance 独立采集 `mcp.json`／`mcp-approvals.json`／`mcp-auth-bindings.json`，只在任一实际存在时创建 closed v16，三项 presence／capturedAt／完整 proof必须准确；原 v2–v15白名单保持。v16继承原 UI严格 codec并接纳无 Desktop或准确 DB1–7，不把v14／v15的特定 DB要求扩大。原配置可含敏感内容，原全文／坏JSONC／UTF8不解析修补；Vault、项目文件与锁排除，原当前 Profile沿journal保留。

实际 Terminal builder→install→删除原candidate后，installed CLI backup／inspect／restore A→B及默认 Service A/B/B-cold已通过1pass／128assert。公开Client核无认证用户来源仍admitted、旧项目批准pending及credential binding required，冷7次HTTP全GET、cursor／原文件／View保持、Model0；旧 C/E和Core Question完整原行保A。当前两份真实Question追加B记录，旧记录不删除或retag；明确stdio connect才initialize/tools-list，准确server／guardian／Service普通退出，冷不重启，卸载保Profile。credential transport未派发，不作为OS Vault／OAuth资格。

raw资产4／129核部分缺失、完整bytes／proof、旧格式／实体拒绝、private守卫和取消无ready；实际Node DB7原v15与新增v16第二次新Store恢复4／40保16MiB完整state。CLI源码外DB5离线argv、既有Source Host／PTY及connection／reconnection恢复依各实际fixture验证：批准文件或source文件仍在时v16，无三文件的原Source mutation／reconnection PTY保持v12／v11。connection实际原文件的v9断言已随v16修正并保全部原37断言，新增三raw proof／bytes断言后1／40通过；首轮完整默认的真实1fail及343unrun保留。阶段完整默认和门禁结果归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07profile-mcp-配置备份恢复)，当前负责合同见[maintenance](../../packages/agent/src/maintenance/README.md#profile-mcp-配置资产与-manifest-v16)与[CLI](../../apps/cli/README.md#开发-cli-离线维护)，取舍见[implemented决定](../../.agents/notes/implemented/architecture/2026-10-07-profile-mcp-configuration-assets.md)。

该入口的本机完整用户链已验证；当前阶段原完整默认611文件／485主作业全部通过，actual0／normal drain899.891s，4074regular与Git保持，三个真实主红和其修正证据保留。`profileComplete:false`保持，Windows maintenance仍未实现，Linux／Windows发行资格、真实Chrome/default OS Vault、默认可信Shell／新Job／formal soak、Native跨代码冷回退／已发布旧样本／完整§35/T/E和最后旧路径退役仍未闭合。37能力仍partial，wholeV13=false，Goal active。工具线程上限拒绝新的独立Reviewer，本片尚未取得独立审查，root自检不替代它。

### 30.2.7 Native 真实代码升级与冷回退

已实施正式 installed Native 的本机真实两代码候选兼容链，补齐 §35/P6 的 Native 冷回退缺口。固定新基线旧提交 `3140fe6d37131050033c66ffd9637fe7cd967da9` 由自己的 Terminal 和 Native builder 构建；与当前 `59b22df5` 加本片 dirty 工作树保持相同依赖输入、Core format 1/Native DB7、productVersion 0.1.0，而 inner、Main、renderer 的实际字节与候选 ID 不同。旧源码与两个原输出在运行前删除，当前实现留在 durable checkout，临时 clone 仅为验收输入。

实际 installed `bin/kite-desktop` 经默认 Main/Service 完成 A 原任务、A 仍运行时升级 B、正常退出后 B 新任务、冷回退 A 读 B 完整正文并继续原会话，再切回 B 冷读全部三条原任务。短回答保真实内联全文并经 Main 完整读取，大正文点击实际窗口按钮；全部原 Command/Run/Model、完整原输出/hash/ref 与持久 caller 记录保持。冷 GET/read-only probe 保 Store 游标、Provider 与业务事实；冷记录不重建 hot 输入。B 的 352041B 完整正文实际进入回退后 A 的下一模型请求。代码指针切换及卸载保 Core/Native 私有数据库 inode/bytes 和原配置，四次 Service 普通退出及所有候选 outer/inner EX 均核实，未恢复数据。

有限原 isolated 作业 1pass/374 条 Bun 断言及实际 driver 断言通过，166.215s；三次真实失败和对应测试修正保留，生产安装/回退逻辑未改。阶段原完整默认612文件/486主作业全部通过，actual0/正常排空992.320s，4077regular与Git前后一致；图内本片Native244256ms、原Terminal跨代码156504ms及原Native lifecycle93656ms均通过。当前根包/八workspace types、API/依赖/边界/测试归属与根readonlyformat通过，最终文档门禁按本地交付范围复核。工具线程额度拒绝新独立 Agent，本片尚无 fresh 独立审查，root 自检不替代它。完整当前合同见[Native owner](../../apps/desktop/docs/native-release.md#真实代码升级与冷回退)，执行与剩余条件归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07native-真实代码升级与冷回退)。

本机 Native 真实代码冷回退不再列为未实施缺口；已发布 predecessor/T029、其他平台、真实 Chrome/default OS Vault 四Auth、默认可信 Shell/新 Job producer/正式持续负载、其余维护恢复及全部 §35/T/E 仍 pending，齐全后才能最终退役旧路径。37能力 status 仍 partial，wholeV13=false，Goal active，本地授权不扩大到 push/PR/发布。

### 30.2.8 Linux 当前 Terminal 安装与维护链

当前 Bun 1.4.2 Linux x64 实测官方 SQLite 3.53.2 的准确 source ID；原 reviewed 集合缺该来源导致真实 builder 拒绝，现按官方 WAL-reset 修复证据加入准确来源，未知版本/近似哈希/额外 metadata 仍拒绝。没有新 schema、API、Shell 后端或生产恢复机制。

原完整 installed Terminal 测试实际完成 Linux 构建归档/搬迁、CLI/TUI、daemon/PTY、同源码版本指针升级/回滚、live lease 与最终卸载保数据；Linux 分支另以实际候选公共 Store 的双 Worker 24 次 WAL 写入，执行安装 CLI backup/inspect/restore/status 和新 Store cold readonly，保原业务历史/config并核原 Session fencing。1 pass/2545 条 Bun 断言/84.250s；原 120 秒期限和全部原断言保持。CI 在 macOS/Linux 调用整个文件并拒绝 Mac-only/echo/过滤命令。第四轮阶段原完整默认612文件/486主作业全部通过，actual0/982.091s、4078 regular与Git保持；前三轮失败及两处原测试修正分别保留，准确证据归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-当前-terminal-安装与维护链)，当前完整合同归[Terminal owner](../../apps/cli/docs/terminal-release.md#linux-当前引擎与安装维护链)。

实际环境为 Ubuntu 24.04.4 x64 用户空间，经 Apple Silicon Docker Linux VM 仿真，Docker 只用于验证。它不接默认 Shell，也不证明 GitHub-hosted 原生 Ubuntu、Linux 真实跨代码/已发布 predecessor/T029、Native/Windows、完整持续负载或全部 §35/T/E。线程额度拒绝 fresh 独立审查，root 自检不替代它。37 能力保持 partial、wholeV13=false；按依赖仍保 Native 真实 Chrome/default OS Vault、默认宿主 Shell/新 Job/formal soak、其余平台与最终退役三项退出缺口。

### 30.2.9 Linux Native 安装生命周期与阶段退出

原完整 Native 安装文件现对 macOS/Linux 执行，修正平台目录、Electron dist、ps executable 列及明确 ESM driver；两次窗口显式开启并核 Chromium sandbox。原45秒driver/120秒整例、Provider1、cold GET、同源码版本指针、双root live lease/强杀与最终保数据卸载保持。Canonical Ubuntu Base24.04.5在Docker VM原生aarch64、UID501、Bun1.4.2/Electron44.3.0/Node driver22.21.1/Xvfb上，Store写锁等待修复后的当前候选再次沿原runTestJob完整1pass/25assert/71.851秒、driver26.455秒；独立builtin Node SQLite3.53.4/Bun3.53.2核实际manifest。首次76.692秒的原证据与默认图SQLITE_BUSY失败另保，取舍归§19.2与Store owner。它仅关闭这个Linux arm64用户链的本机有限缺口，不关闭Linux x64/G1 hosted、真实跨代码/已发布样本或全部Native业务。

x64仿真三次失败保留；临时55秒driver在原120秒仍失败后已撤销，最终原预算不变。补齐git前的arm64设置失败保留。release-candidate在Xvfb执行整个原Native文件，Required unit也在Xvfb执行完整默认图；guard拒绝错误平台、echo/过滤、缺显示或静默关闭。完整合同归[Native owner](../../apps/desktop/docs/native-release.md#linux-arm64-安装生命周期)，准确阶段验证归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-native-安装生命周期)。定义与本机有限结果不能替代hosted通过；新独立Reviewer仍被工具线程上限拒绝，root自检不替代它。

本轮第六次阶段原完整默认612文件/486唯一主作业全部通过，actual0/987.380秒、4079 regular与Git状态前后保持。CLI登记仍在原共享槽及120秒预算内完成；原Source PTY观察和维护资产诊断保持业务断言及期限，维护资产前一轮5秒超时未复现但根因未知。当前macOS Native原完整安装107.403秒、driver41.346秒；Linux有限资格的10项选定输入与本轮冻结实现相同。五次真实失败及修正边界、同名临时runner fixture和最终证据分别归进度；完整unit不证明formal持续负载、其他平台或整个V1.3退出。

当前阶段退出依赖及本机状态如下，彼此不构成等待已确认阶段的新审批：

| 缺口及实际入口 | 完整行为与验收条件 |
| --- | --- |
| macOS 完整混合负载与全局资源 | 默认宿主 Shell 的 execute/read/stop、持久输出、单组件 formal continuous 及 Native 完整用户路径已实际通过。完整负载入口现传递并重新核父runner同一冻结包，macOS可显式collect-blocked按原8outer／九点／60—168分钟预算采集；完成阶段复用原增长门槛，失败保留原JSON。真实450秒九点lifecycle已自然失败于RSS增长，尚无八轮稳定性通过；当前实测归进度，已支持检查通过仍inconclusive，formal拒绝保持。activeResources、handles和整个Runtime全部所属后代仍缺可信观测，单次Shell coalition不替代全局指标。 |
| release install/update/uninstall/标准CLI与maintenance backup/inspect/restore/status | macOS 既有真实制品、GUI/PTY/双lease和保数据卸载、独立引擎与真实代码前驱证据保持；默认 Shell 现另通过实际 installed 前门的 Main/Service 强杀、双层使用锁及保数据卸载。已发布新基线 predecessor/T029、其余必要恢复/安装子场景仍需实际证据；Windows/Linux 按用户顺序留到重构完成后由 GitHub Actions 验证。 |
| 完整能力与整片独立审查 | Native MCP Chrome/default Vault 和默认后台 Shell 用户路径已有本机组合证据；全部适用 §35/T/E、参考功能/既有扩展/未见样本和整片独立审查仍须按原退出条件闭合，root 自检不替代独立审查。 |
| 正式切换后的旧路径最终退役 | 前三项达到实际退出条件后完成必要 legacy 删除，并复验新基线兼容与完整回归；不能以当前无正式旧调用或全量 unit 通过提前宣布整体退出。 |

macOS 安装版 PC 的目录缺失恢复入口现补一条有限证据：沿原 source 观察点暂停旧目录移出／journal 更新前，真实持锁和 SIGKILL 后的 installed Main／Service 均拒绝业务准入且不建空库；installed status／明确 complete 后同窗读回原 Session／新 Store，稳定锁及原目录数据保持。原 Core 七个窗口复用，未将安装版全中断矩阵或整个 R07／W19标为完成；故障 publisher 与实际 installed 消费者的边界见[本片进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08安装版-pc-恢复目录缺失边界)。上述四项完整退出依赖保持。 原 PC 文件变更面板与编辑器选择另沿原组件/leaf迁入，实际 File receipt 保存中立预览，Main 从已读 Message/source Execution 精确核对；旧预览不可用不补造。当前仅收束这一完整操作阅读与文件变更路径按钮，旧消息路径入口与常规配置默认摘要现沿原组件迁入，当前限定证据见同进度“原消息文件路径与常规摘要”，上表完整退出条件保持；首次与冷读和真实失败归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原文件变更与编辑器入口迁入)。

完整能力缺口中的 T055 当前会话展示已补齐：正式 TUI 和 Native 分别显示主轮次事实、当前 Session/Store 未结束 Job 数与未知数；父完成不清后台，准确停止一项不改 sibling，旧 Store 历史不计入。原真实80×24 PTY与installed默认Native完整文件已通过，详情见[本阶段证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08父轮次完成与后台状态分别显示)。完整能力及其余§35/T/E条件不因这项展示闭合而默认通过。

正式 TUI 原有 `/language` 的固定提示缺口现另补齐：后台/恢复/文件恢复/待决选择/文件候选/粘贴与宿主提示沿已保存语言呈现，原业务材料和机器身份保留。普通输入与答案的 paste 显示和光标行采用同一 cell 宽度，保存失败、原 GET-only 和关闭语义不变。实际原 paired/shared 完整偏好 PTY及准确回归范围见[当前阶段证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08正式-tui-的语言提示与原始内容)；不以此替代四项退出缺口或整体能力通过。

默认宿主 Shell 的原候选接口核验保留：本机 SDK 27 声明的后代范围 Endpoint Security 接口最低要求 macOS 27.0 和对应 entitlement，当前 macOS 26.7.1 运行库没有该符号；后续实际交付的launchd/coalition方案见§30.2.12。原接口探针与未验条件归 [Jobs owner](../../packages/agent/src/jobs/README.md)及[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07宿主-shell-完整后代接口的运行资格)。用户后续已授权本任务Chrome认证测试，原入口passed见§30.2.13；Windows/Linux按用户要求留到重构完成后由GitHub Actions验证，原浏览器状态读取拒绝不再作为本机资格的待答项。

37能力保持partial、wholeV13=false、Goal active；本地stage/commit授权不扩大到push/PR/发布。

正式 TUI 的结果阅读缺口现补齐：空 Enter 只展开／收起当前尾部原结果，排队输入和同会话刷新保选择；Ctrl+T沿既有原完整reader／缓存显示或隐藏reasoning，明确unsupported/unavailable，原执行／导出语义保持。完整本机Terminal候选包的正式前门、默认Profile、包内Bun/Service与80×24 PTY实际1/17通过，原Provider2、9MiB全文、原Artifact refs、两次0600导出和所属退出／冷重开保持；原20秒滚屏PTY1/169及五UI文件48/420通过。当前四项依赖仍成立，准确原红、收束完整默认和独立审查限制归[本轮证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08正式-tui-的工具结果与思考查看)。

### 30.2.10 Linux 真实代码升级与冷回退

本轮沿实际installed CLI/Native入口补齐Linux arm64的A→B→A→B完整代码兼容链。Mac仍固定3140原提交及原前端差异断言；Linux固定首个准确builtin SQLite3.53.2已准入的原提交1b796e30，由各自原始Terminal/Native builder构建，锁文件/八workspace/补丁/SQLformat1保持。原Mac前驱在Linux的准确来源拒绝保留，不修改旧源码、引擎白名单或版本文字；取舍归[平台前驱决定](../../.agents/notes/implemented/testing/2026-10-07-platform-real-code-predecessors.md)。

Canonical Ubuntu Base24.04.5、Docker VM原生aarch64、UID501、Bun1.4.2/Electron44.3.0/Node22.21.1/Xvfb上，完整Terminal文件actual0/336条Bun断言/60.741秒；完整Native文件actual0/374条Bun断言及窗口断言/171.298秒、driver80.070秒。四次普通退出、全部候选双EX、原Store/Command/Run/Model/caller、352041B正文/hash/ref、冷GET零Provider/游标保持、回退后新任务含B全文与卸载保DB/config/inode均核。Linux实际Agent worker字节变更，Main制品hash不同、renderer相同，不能认定renderer逻辑演进已验收。原360/420秒整例、30秒命令、120秒driver和15秒窗口期限保持。

release candidate现另执行整个POSIX Terminal、Mac Native及Xvfb Linux Native跨代码文件；守卫拒绝关闭、错平台、echo、过滤或缺显示。Required unit仍完整发现及完整历史。最终合同分别归[Terminal owner](../../apps/cli/docs/terminal-release.md#验证边界)、[Native owner](../../apps/desktop/docs/native-release.md#linux-真代码升级与冷回退)和[发行约束](../active/release-control.md)，原失败、准确输入与阶段默认回归归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-真实代码升级与冷回退)。本轮新的独立Reviewer再次被线程上限拒绝，root自检不替代它。

本轮第三次原完整默认612文件/486唯一主作业全部通过，actual0/1019.747秒，4080 regular与HEAD/status保持；原并发4、集合、预算及断言保持。Mac Native/Terminal真实代码分别278704/151140ms，Darwin失败启动修正整个原文件在同图1310ms通过，严格40次throw/FD集合/ECHILD断言归准确owner子进程，原生产端口与停止证明不变。原wrapper的同名临时fixture26ms另核来源，正式作业只运行一次；两次真实红、精确修正和完整审计归进度。当前Root与八workspace types0，完整默认之后仅补三份阶段证据文档；这不关闭formal连续负载、其他平台或已发布样本。

§30.2.9的四项退出缺口继续按依赖成立，本轮仅关闭Linux arm64这条本地真实代码链；G1 hosted Linux x64/Windows、已发布predecessor/T029、Native四Auth/default Vault、默认宿主Shell/新Job/formal连续负载、其余维护及完整§35/T/E、最后旧路径退役均未由本片关闭。用户已确认保留macOS宿主工具链和广泛只读宿主视图，Linux容器只用于验证。37能力仍partial、wholeV13=false、Goal active；本地授权不扩大到push/PR/发布。

### 30.2.11 Windows 完整维护入口的文件端口

沿§30.2.9第三项的实际 maintenance backup/inspect/restore/status/reconcile，已接入Windows Bun x64 private文件策略、原FD/readonly SQL pin、FA metadata/FR immutable media与原source身份的same-volume write-through发布。完整既有v2–v16 grammar、源DB/WAL配对复制、外部稳定EX、新Storefencing、保旧目录、原请求不改标/不重放、profileComplete:false保持。installer内部锁位于被移动root、Windows deny-delete sharing、标准PATH及Native加载前身份仍是独立设计与验收边界，不只翻平台guard，也不调用旧install-oss-candidate路径。

实际代码和用户入口归[maintenance owner](../../packages/agent/src/maintenance/README.md#windows-维护文件端口与验收边界)，验收用[Windows维护完整CLI argv](../../packages/agent/test/isolated/maintenance/windows.test.ts)与[原生文件pin](../../packages/agent/test/isolated/windows-path-security/default.test.ts)。actual Windows x64须核实际Bun/selected engine/DACL/HANDLE/sharing、17MiB完整media、超过8MiB caller、源presence/bytes、busy、原身份/newStore冷读、准确journal complete/rollback及原private/readonly拒绝；backend/engine不可用不能skip。开发CLI代码接入不代表installed、WindowsNode或NativeUI资格，journal确定性中断不冒称SIGKILL全矩阵。持久取舍仍为[proposed](../../.agents/notes/proposed/architecture/2026-10-07-windows-maintenance-file-publication.md)，需要原生结果才能升级资格。

本机仅macOS arm64，现有PATH未发现Windows VM/兼容执行工具，已询问现成原生Windows环境，尚未收到方式；没有安装VM或从非Windows结果推定实际ABI。首轮完整维护邻接22文件/22作业、108pass/1762assert/10平台skip，actual0/43.026秒，4081regular与Git保持。新增跨包测试首次放CLI owner导致TS6059/rootDir红，原CLI失败日志保留；测试已归Agent维护owner，使用实际CLI argv且生产依赖未放宽。主Agent新增原source移动前后FileID核验后，最终冻结输入已执行原完整默认和必要门禁，结果如下；准确版本、失败、最终范围归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07windows-维护完整入口接入)。新的独立Reviewer仍受线程限额，root自检不替代它。

最终第二轮原完整默认613文件/487主作业全通过，actual0/997.523秒、4082regular和HEAD/status保持，原并发4/预算/断言不变；首轮沙箱loopback即时红、Python EPERM与授权同Bun探针分别保留。raw formal-terminal的27ms同名事件来自原临时TUI fixture，正式作业仅一次28453ms，main审计487逐项一次成功；五个故意负例子不删除。Root与八workspace types、API/边界/runtime及docs/impact/plan-evidence通过，Windows两维护案例仍平台skip。实际源码外CLI维护及Mac Native/Terminal全代码链通过不外推原生Windows，准确范围归同进度。

本片只关闭Windows维护文件端口的源码接入，原生实际验收尚未闭合。四项退出缺口继续成立：Native四Auth/Chrome/defaultVault、默认宿主Shell与完整fork/setsid/持久Job/formal负载、完整release与维护各平台/发布样本/恢复场景、最后legacy删除。37能力仍partial、wholeV13=false、Goal active；保留用户确认的macOS宿主执行语义，容器只作为独立验证；本地授权不扩大到push/PR/发布。

### 30.2.12 macOS 默认宿主 Shell 与当前验证顺序

用户已确认保留宿主 Shell 语义，不把 Linux 容器设为默认，并明确先解决 macOS，Win/Linux 在重构完成后交给 GitHub Actions 验证。现有跨平台资格条件不放宽；不再等待本地 Windows 环境、不安装或重开 Linux 验证，也未获授权 dispatch workflow/push/PR。此前平台阶段结果保留各自冻结范围。

默认 ProcessService 已从真实 Terminal/Native runtimeAssets、Profile/coordination、Bun/shell 和宿主运行根装配 macOS Seatbelt/launchd resource coalition。普通 Tool/Job 分别授权；最终 markDispatching 接受的准确权限快照才选择 Full 或 Workspace 写范围，人工及自动批准保原 snapshot。宿主 HOME/广泛读取与 fork 保留；私有根、runtimeAssets、准确祖先 unlink、temp exec 和非 Full Unix socket 边界实际执行。准确原 guardian 的 resource coalition task count 与 pidversion 信号覆盖 setsid/orphan 后代，原根占位/组证明和一次 reap 继续有效。当前合同归[Jobs](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)、[Service](../../apps/service/README.md#默认-shell-装配)及[新决定](../../.agents/notes/implemented/architecture/2026-10-07-macos-host-shell-owned-coalition.md)。

已执行真实 host 11项61断言，根及默认Task子Agent的权限/Core/Service三文件33项343断言；源码外默认候选和平台报告保实际 Provider/Job、输出 SHA、全树停止、cold 原结果/游标及零重放。持续负载的新默认 producer 使用两 Service、20原 Session、普通 Files/Task/后台 Shell，固定每 Job 65536次64KiB SHA256，busy 仅累计实际子程序计算区间并集。两轮短试跑40个 Command实际完成/cold无重放，但短结果不授正式450秒资格。正式第一轮259 Shell成功/1unknown后以180秒原操作期限失败，原记录与准确注册absence保留；准确标签absence有界等待后的原组件通过保留；子策略接入后当前制品的一轮有两个尚未返回handle的启动unknown，原因尚未确认。有界私有启动诊断接入后，当前14cycle/280Command正式组件actual0、busy并集482073ms、最长operation13634.693ms、280unique execution/coalition/cold零重放全验，原红不拼接且不据新绿称旧启动问题已修复；最终证据归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07macos-默认宿主-shell-与持续负载)。8outer/60分钟、完整资源/release、其余§35/T/E与跨平台不由单组件关闭。 当前实现的原完整默认615文件/489唯一主作业全部实际通过，4089 regular与HEAD/status保持，whole_default=true、wholeV13=false；当前源码及限制的准确证据归进度，不闭合旧启动unknown原因或独立Review资格。

§30.2.9的默认 Shell 缺口已实际推进到上述 macOS 默认路径与持久消费者，macOS正式组件已通过；本阶段当前源码的完整默认结果另登记。Native四Auth的本机真实Chrome/default Vault组合已按下一节通过；其他产品/维护/已发布样本与最终 legacy 删除仍按原退出条件。37能力partial、wholeV13=false；独立Reviewer受工具线程限额尚未取得，root自检不替代独立审查。

### 30.2.13 Native MCP Chrome 与默认 Vault 资格

用户已明确授权仅本任务Chrome测试。原[人工资格入口](../../apps/desktop/scripts/qualify-native-mcp-browser.ts)在HEAD `ea93e43bf4f8ced61b2d7bfc973c4dbb40055f0f`、macOS26.7.1 arm64、Chrome154.0.8037.98 上 actual0/58.396秒，最终qualification passed；冻结4089regular与Git前后保持。源码外Native/Terminal候选在构建前固定自有HTTPS loopback与公开测试证书，仍用真实默认opener、默认OS backend和普通Ask。CUA精确测试页返回Chrome不可用，未扩大读取；实际default opener导航、PKCE与原callback由原wire验证。准备页到达后再启动原120秒Login，Agent未操作浏览器证书提示或修改系统信任。

四Auth与准确取消均取得原C/E/binding终态：两次成功Login、一次cancelled Login、一次Refresh、两次Clear和一次Revoke；三次真实document/navigation对应两次code exchange和一次held取消。fresh Service复用现有材料，冷列表零POST、明确Check只查原IDs，其后独立连接不增长authorize/DCR/code exchange。Clear没有远端revoke，原cancel没有额外code exchange，Revoke实际一次；清理后第三Service再次核absence，fresh backend absence与三个Service正常退出及所属进程无残留成立。

本机组合缺口已关闭，原报告/制品身份/输入与日志SHA归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07native-mcp-chrome-与默认-vault-验收)，完整当前边界归[Native owner](../../apps/desktop/docs/planning-and-settings.md#native-mcp-完整设置)。`productionDefaultNetwork:false`，不外推真实外部AS/账号或其他平台；新的整片独立审查仍未取得，37能力partial、wholeV13=false。Windows/Linux仍按用户要求在重构完成后由GitHub Actions验证，没有dispatch/push/PR。

### 30.2.14 Native 默认宿主 Shell 完整用户路径

macOS 默认 Native 的后台 Shell 用户路径已由[源码外生命周期验收](../../apps/desktop/test/isolated/native-shell-lifecycle-bundle.test.ts)覆盖：完整候选真实安装、删除全部原输出后三次沿 `bin/kite-desktop` 启动，实际页面信任与 Full 选择、普通 compatible Model/shell.launch 配置、默认宿主 Shell 产生三项后台工作、两个父 Run 实际 completed、完整 stdout/stderr 原文、准确单项停止及另一项继续。原 PID unique/version、真实不同组/orphan、所属 coalition 空与持久 processTreeStopped 各保独立证明。没有 configure/Job/权限/backend fixture 注入，原 cold consumer 与突发缺口断言保持。

Main SIGKILL 后默认父 EOF 收尾 Service/Job；Service SIGKILL 后 guardian 清空全树，丢失的持久停止结果仍未确认。两次冷 Native 保原 Store/Command/Job/输出/游标、零 POST/Model/文件效果重放。使用锁由实际进程持有，Service 崩溃但 Main 仍在时卸载仍 busy；全部退出后准确候选双 EX 与成功卸载通过，Core/Native DB/config 原 inode 和完整字节不变。外部 C producer 按真实只读落盘回执节流，输出每流 198000 字节、全文大于 64KiB 预览；它不作为突发吞吐或 60分钟 formal 证据。当前安装入口冻结与运行数据归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08默认-shell-实际安装入口与保数据卸载)，先前搬迁原失败和完整结果保原段，负责边界归[Native owner](../../apps/desktop/docs/background.md#native-job-完整已保存输出)。

本片 Native 资格不修改生产 Shell/权限/API/Runtime 或旧默认断言。当前完整回归暴露的 Skill 目录超时另由[Service 同源目录](../../apps/service/README.md#同源-skill-知识目录)保全校验并限制独立 I/O 并发，准确原失败和最终输入结果归进度。macOS 完整资源三项、installed/已发布样本与剩余恢复、整片独立审查及最后旧路径退役继续按§30.2.9的四项依赖推进；Windows/Linux仍依用户安排后交GitHub Actions。37能力保持partial、wholeV13=false，本地stage/commit不扩大到push/PR/发布。

### 30.2.15 回到完整用户能力迁移主线

原PC空间行已接一次Workspace批量移除、默认保留的Main原生确认与持久原申请查询；显式离线GC进一步清理过宽限且任务全部终态的已移除空间正文，同空间Fork一起清理，原receipt／删除边界／Command去重事实保持。活动、未知或待核对工作保留证据，私有未发送草稿保留。单会话物理清理及存活Fork来源保留、macOS安装版五项常用维护已取得对应入口的有限证据；其余维护恢复与完整永久删除资格仍未闭合，不能据局部通过宣布全阶段退出。DB8／manifest v17仍只承载原申请资产，Core基线未变，详见[当前增量](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08已移除空间的显式历史正文清理)。

用户要求先执行方案主线，停止追加资源优化切片。正式 TUI 的 `/resume` 搜索与 D 默认保留确认现已接公共单 Session 删除；实际完整候选/共享80×24终端核默认零写、只删除另一原 Session、当前活动 Run 保持及最终完成。实现和当前验证范围归[阶段进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08正式-tui-会话搜索与删除确认)，不重复已闭合的 Native Chrome 与默认 Shell 资格。

用户随后明确重点是 PC 客户端，TUI 按必要验证收口。正式 Native 的项目会话目录现已补齐按原项目分组、独立展开收起、空项目和原选择/草稿保留，证据归[PC 目录进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08pc-客户端项目会话目录)。用户进一步确认复用原 kite-desktop，不从零重建 PC UI。正式 Native 已接原 SessionPage/Sidebar/Conversation/Composer/RightSidebar、主题/CSS/字体和原 Vite/Tailwind renderer；结果归[原 PC 展示迁移](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08复用原-pc-桌面展示层)。主线先完成已有 PC 页面/交互的调用适配，Workspace 批量移除/GC 等服务能力仍按原 owner 补齐；之后按既有依赖完成剩余恢复/installed 维护及已发布样本验收、macOS 原资源退出、完整迁移独立审查和最终旧路径删除。现有 RSS 失败保持退出未通过，不以局部默认通过放宽；Win/Linux 仍按用户安排重构完成后由 GitHub Actions 验证。37能力partial、wholeV13=false，授权仍仅本地提交。

原模型与思考双栏浮层、宝石滑块也已接入正式 Native；准确路由和服务档位适配及 macOS 窗口证据见[选择器进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-模型与思考选择器)。此项收束不提升余下 PC 页面或全阶段的退出状态。

原安排任务页与右侧编辑表单已接入 Native，沿现行手册仅提供页面草稿、禁用保存，不以 UI 状态补造服务调度；工作台仍隐藏。实际入口与原草稿往返、晚创建隔离及源码外窗口结果见[安排任务进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-安排任务草稿页)。原新对话准备与首次发送亦已接正式 Native，沿原页面／建议／项目分支／模型权限选择、已有创建和输入链完成，未知只查原提交，失败保原 Session 和草稿；真实窗口及消息接管修复见[新对话进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-新对话准备与首次发送)。原全局目录状态／时间排序亦已接公共同快照 activity 并复用 Sidebar，未选中原会话的 pending、真实事件时间、分页冲突／失败保事实和 macOS 冷读已核；见[目录进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-全局会话状态与时间排序)。剩余 PC 页面细节及后序依赖仍按原计划推进，完整阶段退出未通过。

原环境信息卡和只读子详情已接入当前会话，保留原卡布局、准确停止、完整日志与返回主会话的草稿／等待提示；全局总览继续独立读取。实际 scope、目录 reset 与 macOS 窗口证据见[环境卡进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-环境信息卡与只读子详情)。后续按原依赖推进 Workspace 批量移除／物理 GC、installed 恢复与发布样本、macOS 原资源退出、独立审查及阶段完整回归后最终旧路径退役；本片局部通过不关闭这些依赖。

当前 macOS DB8 原代码回退也已沿复用原页面收束有限边界：固定相同11项依赖的a2b6441f原DB7源码，保真实Agent／Main／renderer差异、原四次兼容窗口和新两冷窗口；旧私有格式拒绝保数据，切回当前版本后只查原申请，六Service普通退出和最终卸载保持。准确失败、当前513断言／320.79秒及限制归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08native-db8-真实代码回退)。原17MiB页面刷新红现已修复，原完整管理窗口保持全部断言与10／45／60秒预算，actual0／25.70秒；Main合并连续通知、同范围历史刷新保展开全文，准确范围见[刷新进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08native-大输出刷新与全文保留)。macOS RSS／八轮／全资源退出、其余必要恢复、独立审查、完整默认与最终旧路径退役仍未闭合；Win／Linux按用户顺序留到重构后Actions，37能力partial、wholeV13=false。

原工具过程与结果阅读已接入正式 Native，继续复用 ToolActivity／ToolRow：历史以原 Execution与准确结果核状态，当前工具沿真实活动 Run，未知版本保原文，请求目标不取得文件动作；Files read当前版本3入口亦补齐。原窗口的活动／失败／冷读与有限读取证据归[工具迁移进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原工具过程与结果阅读)。原 Conversation 的轮次折叠／最终正文复制、相邻已知读取聚合及默认问答已保存回执现沿准确公共事实接入，恢复终态保出处，Fork／Include 不查询来源后来的 Run 状态；实际结果归[轮次迁移进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原轮次阅读聚合与问答回执)。自动审批／通用交互历史、全部恢复组合与完整PC核对、维护恢复、macOS资源退出、独立审查、最终回归与旧路径退役仍按原依赖推进。

原审批面板现复用原 Approval 及其范围菜单，公共只读授权观察区分保存、受理与执行事实；当前职责归 [Native owner](../../apps/desktop/docs/session-controls.md#原审批面板与授权观察)，实际窗口和原授权门禁结果归[审批迁移进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原审批面板与授权观察)。原会话 Composer 的权限／准确停止及 macOS 当前 Store 的 Auto 批准、拒绝、转人工及停止后迟到批准不派发现已沿默认链核实，首次和冷读范围归[控制与 Auto 进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原会话权限停止与自动审批闭环)。全部封存／恢复组合与完整 PC 核对，以及后序维护恢复、资源退出、独立审查、最终回归和旧路径退役仍按原依赖推进，37能力保持partial。

原输入区累计缓存命中率现沿原Composer接入所选会话的真实Model用量，完整已读历史按原Execution累计／封存副本去重，无缓存样本不显示0%；来源、迟到、默认窗口首次与冷读证据归[缓存指标进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原输入区累计缓存命中率)。本片仅补原PC已有显示，继续上述退出依赖，37能力partial／wholeV13=false。

原 kite-desktop 启动页现已迁入正式 Native，首次 attach／完整目录核实后进入，初始化失败明确重试，旧代次迟到隔离，进入后断线保原页面与草稿。DOM 与原 macOS 整窗口首次／冷启动结果归[启动迁移进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原启动页与初始化重试)。剩余页面／封存恢复组合和后序依赖继续核对；37能力partial／wholeV13=false，阶段退出未通过。

原用户菜单三档主题与 Main 窗口底色已沿原 Hook、nativeTheme 和本机偏好迁入；独立窗口端口不打开 Service caller。原四项主题断言、闭合 IPC、实际 macOS 整窗口的菜单／引擎／冷启动结果归[主题迁移进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原主题与窗口背景联动)。实际引擎信号与物理 OS 切换／高速拉伸分开，不提高完整 PC、资源或 §35 退出状态。

原消息复制和标题栏双击缩放的宿主回调已接正式 Native，复用原 SessionPage／Conversation 资格与完整正文，不从浏览器替身推导系统剪贴板效果。原 1 MiB UTF-8 限制、准确窗口／frame 和零业务 caller 保持；局部 DOM 与源码外 macOS 窗口范围归[窗口回调进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原消息复制与标题栏缩放)。原全部页面／封存恢复组合、installed 维护恢复、资源退出、独立迁移审查、最终回归与旧路径退役仍按原依赖推进，37能力partial／wholeV13=false。

原二十秒退出收尾与紧急退出流程已复用原函数接到正式 Main，完整活动检查沿原两秒期限，只读撤销所属 GET，未知时默认保留服务。关闭／activate 和正常退出仍沿当前唯一清理；原测试、源码外窗口与有限完成通知 fault 的准确范围归[退出迁移进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原窗口关闭与退出收尾)。这不代证保存启动诊断、完整封存恢复或全部 installed 故障；继续原 PC 主线及后序资源／独立审查／最终退役依赖，37能力partial／wholeV13=false。

原“保存启动诊断”现已复用原函数／启动按钮接入正式 Native：只在本次所属 Service 提供有效闭合诊断时可保存，系统对话框选新的私有 JSON，取消零写／已有文件不覆盖；保存失败可改名重试，外部修复存储条件后同窗明确重试。Service 真实 Store 故障只报当前 `data_unavailable/opening_store`，不补造旧数据迁移分类或覆写原坏文件。20项局部／204断言、两端types与原源码外 macOS 整窗口1／13及全部driver／94.75秒通过，原业务／退出／双锁与预算保持；准确输入及受限环境失败归[诊断迁移进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原启动诊断保存与明确重试)。完整PC封存恢复、installed维护恢复／样本、macOS资源退出、§35独立迁移审查、最终回归／旧路径退役及后序平台仍按原依赖推进，37能力partial／wholeV13=false。

原页面的封存大Model正文已补齐当前Store／原出处分开核对，Service保原head出处，Main从已观察Message核原Model后只读完整Core链。macOS实际installed默认窗口完成明确Fork、包内CLI备份恢复、首次与冷读及零业务重发；复制资格仍归原组件，准确失败与有限范围见[恢复正文进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09恢复后封存-model-正文)。其他封存／恢复组合和完整PC验收、剩余installed／发布样本、macOS资源退出、§35独立迁移审查、最终回归／退役与后序Actions保持，37能力partial／wholeV13=false。

原已回答问答也已沿原 Questionnaire／ToolRow 完成 installed 的源会话与封存 Fork、真实包内备份恢复和首次／冷读。Core 私有出处从原 Command／Run 固定读取，Main 只核原终态 Execution／完整结果；原答案和 Store 保持，阅读零 POST／Provider，封存不查来源 Run 后来状态。当前证据及新增测试的真实失败归[问答恢复进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09恢复后已保存问答回执)。其他 PC／交互恢复组合、必要 installed 维护和已发布样本、macOS RSS／八轮／全资源退出、§35 独立审查及最终回归／旧路径退役仍按原依赖推进；Win／Linux 留到重构后 Actions，37能力partial／wholeV13=false。

原“会话工具→交互记录”现已明确读取新 Store 实际保存的恢复历史；公共 origin query 默认 current，仅历史明确 all，当前回答／受理／派发守卫和 SQL／私有格式保持。原卡与 SDK 完整附件分别核当前准入和原出处，Fork 不补来源后来记录。真实 Core／HTTP／Main 的问题、计划、child 审批、取消和大附件首次／冷只读，以及现有 installed 问答窗口的同一原记录、Fork 空历史、包内恢复和冷读均已核实。准确范围与新增断言失败见[恢复交互进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09恢复后完整交互历史)；其余 PC／必要维护样本、macOS 原稳定性、§35 独立审查和最终回归／退役保持，Win／Linux仍留重构后 Actions，37能力partial／wholeV13=false。

原PC主入口的正式适配现进入整轮默认回归核对。实际动态失败暴露原计划窗口仍按旧私有入口先模式后信任，与现行PC未信任不修改权限的承诺冲突；正式页面保原提交门禁，并将未信任的会话工具模式表单明确只读，原夹具先信任再设Ask后四种计划决定／独立审批／Files／冷读通过。Context仅修自有结束标记观察，完整CLI登记、封闭Terminal安装制品、真实Native版本链与Terminal大正文导出仅转现有独占分类，发现及全部原预算保持。后续实际默认暴露的TUI选择误读只核最新完整帧的准确行；PC真实升级窗口仅兼容前驱与原迁入组件的消息名称，保原完整正文、六个冷窗口和全部业务断言，有限复验通过。原MCP窗口也按全屏设置实际返回会话完成来源决定和独立审批，再回设置核同一原申请，原完整源操作／工具全文／一次效果／冷查回通过。当前Skills切会话同样沿原“返回应用”导航；installed恢复测试按迁入原启动页的完整错误提示定位，保原业务拒开和明确reconcile链，实际结果归同一PC主线。准确输入、真实失败与当前完整回归结果归[PC主线进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09pc-迁移完整默认回归)；本轮先收束当前完整PC默认，后序macOS资源、必要installed／发布样本、§35独立审查及最终旧路径退役保持，37能力partial／wholeV13=false。

### 30.2.16 完整能力的当前退出顺序

当前正式 root／Desktop release、build、default与CI已退出旧运行闭包，旧Desktop普通脚本明确拒绝；历史显式library／qualification／固定predecessor保留其实际消费者和出处。§29.6／§35.1要求正式无旧业务carrier／writer／fallback，§35.2保历史分支与旧数据，不能将删除全部历史源码新增为阶段验收。能力映射的退役列据此归位，37行partial仍保完整资格未闭合；后续只核残余正式运行／依赖，不从文件留存推新实施目标。

用户2026-10-13进一步明确：Win/Linux 当前只要求 Actions 接线和未实测备注，不要求本轮原系统执行；本阶段按这一范围验收配置，不从接线推原生通过。当前实施集中收束 RSS／完整资源／出生后代与§35／最终退役，最后统一验证，原RSS和观测原断言不变。实际改动及结果归[集中收尾进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13actions-恢复接线与-sql-语句缓存-owner-收尾)，下方历史平台待验记录保各自当时范围。

2026-10-13 按原 §35／formal verifier 核回真实退出条件：历史 SIGTERM 首发送者未知与助手全文未直接观测 OS 粘贴字节继续如实保留，但不将“解释首发送者”和“用户必须再人工粘贴”作为新增独立门禁。当前已验证功能按准确源码、完整断言和既有结果收束，原 RSS／全资源／出生后代、后置 Win/Linux 实际资格和全部适用 T/E／最终退役仍保持。此次纠正不授平台、P5/P6 或整体完成，准确证据及仍待验范围见[门禁收束进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13回到原退出条件收束额外诊断依赖)。以下历史轮次保各自输入与当时状态。

当前37行能力的正式入口、公共producer／consumer与原断言范围先由三组只读源码审查核对，再由两名新的非参与式审查者分别独立核第1–19、20–37行，未发现新的可复现macOS行为缺口；这不等于37能力或全部适用T/E完成，历史实现参与者的审查也不冒称全体非参与式审查。映射明确CLI原Job核实依可靠adapter，Native／TUI有限Run／report／interrupt及原申请查回不承诺通用Job核实；导出早期“正式入口未切换”保为当时范围。DB9资产恢复、安装版中断恢复和真实代码切换复用各自证据，不新建单一窗口作为门禁。原RSS失败尚无对应新资格，也未定位可安全修改的剩余分配持有链；全Runtime出生完整性及Bun资源／handles缺可靠来源，Windows原合同guard与后续Win/Linux Actions保持。审查范围、五项退出依赖及本地交付归[当前能力核对](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11正式能力源码与退出依赖核对)，37partial／wholeV13=false／phaseExit=false。

此前macOS MCP独立审查发现普通失败建立和失败replacement的停止详情消费者遗漏，以及普通失败结果缺冻结configDigest；旧连接已停的此前修复不能代这两条完整失败恢复。四生产文件已补齐共享closed停止解码和准确原failed Query，原四文件34／666、默认macOS stdio失败→查回→独立新连接→全文工具→独立Tool Ask／一次效果4／80均通过。首次原完整默认在Native基础窗口的重复／提前审批观察断言真实红；最小夹具修正保96条完整assert及原序／预算，第二次准确未筛选默认actual0／1400.998秒，原714文件／575正式作业全启动／完成／通过，4386tracked regular输入／Git全等。强制门禁通过，局部Native MCP设置计划已归位并删除；精确输入、原红、SHA及限度归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-失败建立与完整连接恢复)。下方第十七次全绿只属此前冻结输入；37partial／wholeV13=false／phaseExit=false及五项退出依赖保持，RSS／观测未补证，Windows合同guard与后续Actions不由本机结果关闭。

当前本片收束为第十七次准确未筛选 `bun run test` actual0／1406.045s：原714文件、575正式作业／parallelism4不变，全部启动／完成／通过，零失败／未开始，六独占导出／登记／Native跨代码／安装／恢复中断／Terminal包原整例全部通过。4386tracked regular输入与Git全程全等；日志SHA `54f76a3fb79c5c8387ec5b26bbc711255179d8837deab69f352f1c07b975a8e8` 和实际收据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)。wholeDefault=true仅覆盖当前macOS冻结输入，下方各原红及其当时待收束状态保留；未放宽原断言／期限／强制门禁或排除测试。MCP正式停止消费者与完整连接／Tool／取消／正常退出、独立安装版本和维护恢复按本片结束；余下最多五项依赖为Windows原合同后端、RSS／全Runtime观测、后续Actions平台实证、完整37能力／适用T/E独立审查、最终旧authority退役及阶段收束，37partial／wholeV13=false／phaseExit=false。结果文档补记不改变source／依赖／测试输入，复用本次完整回归并按既有授权仅本地交付。

正式 MCP 停止结果消费者已按现有授权提交 `0477677a`，连接／刷新／重连／下一 Model 独立 Tool 审批／一次效果／取消及正常退出的 macOS 证据保留。其后原Native长历史的未变化全文改为memo只按text，私有Context更新独立文件链接并保当前回调和撤销；完整读取／EOF／准入、全部原断言和75／90秒保持。原5051条／超过8MiB、两次物理SSE缺口、live rename、Provider0和自然退出已在独立窗口及第六／七次未筛选默认通过。第六次新TUI Workflow question红只改原10秒内最新完整答复帧准入，原未知→两次明确GET含首回复丢失、完整答案及取消均保断言／40秒，并在第七次默认通过。

第七次完整默认实际exit1／393.916s，168作业通过、Terminal跨代码前驱在Service清单拒绝、406未开始。真实11输入为9项同字节、原Agent入口增量及Service已提交windows-native-bootstrap入口增量；当前只补Service对应path两个唯一锚点生成后的全字节匹配并保存双方SHA与独立match，固定原a2／旧源码与builder／依赖／基线／引擎和实际代码差异守卫保持。原Terminal跨代码整文件1pass／336断言／118.88s，原Native1pass／643Bun断言／221.20s，完整安装切换／冷回退／DB9拒旧与查回／backup-inspect／正常退出和卸载保数据按各自原范围通过。新冻结输入仍须未筛选完整默认收束；源码、真实红及证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)，RSS／全观测、Windows原合同guard、后续Actions、§35／最终退役和整体阶段门禁保持。

第八次完整默认实际exit1／653.307s，原575正式作业中373启动且排空、372通过、四pending卡PTY一个作业两场景红、202未开始。Native长历史／TUI Workflow／Native MCP和Terminal真实版本链在本轮通过。两PTY各已输出一次原完成Model正文，夹具最后却只看最新动态状态帧；只把原最终文本等待接已有完整终端材料出口，原完整两场景2pass／116expects／12.77s，全部审批／原未知零重发／四POST两GET／完整附件／Core完成及8／30秒保持。原日志和红保留，不改生产Static／卡片或删断言；当前新输入仍须未筛选完整默认，整体阶段保持未退出。

第九次完整默认实际exit1／644.624s，342正式作业启动且排空、341通过、Native会话初始权限观察拒绝一作业红、233未开始；四pending卡及Native跨代码exclusive本次未开始。原直接mode→refresh→trust跳过正式Panel未信任模式只读顺序，mode已一次POST成功、trust零POST，不能归因于大正文。只把夹具准备迁到核范围并信任→当前trusted→Full保存，原默认Auto、全部后续业务／断言及45／60／10／30秒预算保持，生产观察／CAS／消费守卫不变。原完整会话1pass／3Bun expects及原Node断言／18.75s，实际各一次trust／mode、完整Fork／>17MiB／CAS／unknown查询／Provider1与六所属进程普通退出通过；准确红与新冻结默认状态归同一[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)，整体阶段仍未退出。

第十次完整默认实际exit1／700.729s，405正式作业启动且排空、404通过、Windows安装关闭控制流mock一作业三场景红、170未开始；上述六条本机用户链在本轮通过。新红未到原故障点：前两例缺可选CLI登记的准确absence，第三例缺新增纯derive export且误报Native marker存在。只补原mock准备，生产parser／关闭守卫和全部原错误对象／保锁／顺序／4秒与默认5秒均不改，原完整文件3pass／12expects／61ms；该本机逻辑结果不授Windows原生资格。准确输入及新默认收束归同一进度，资源／平台／完整阶段门禁保持。

第十一次完整默认实际exit1／467.685s，232正式作业启动且排空、231通过、原Artifact八路并发发布一作业红、343未开始。真实登记后的公开读流新增确定性回归在旧实现观察同inode临时链接删除的nlink2→1／ctime变化及EOF拒绝；原七例／断言／预算保持。POSIX仍保hardlink不覆盖、完整hash／size／mode／inode／ctime守卫，只将writer一次关闭与temp移除置于首次验证／登记之前，并保原close失败不删temp顺序。首轮原七例加新增一例8pass／74expects，相邻原流／scope／真实恢复七例131expects通过；跨进程两syscall短可见窗口不称消除。最终仍须新冻结未筛选默认收束，准确原红与范围归同一[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)，不独立扩展故障矩阵或提前退出阶段。

第十二次完整默认实际exit1／105.564s，34正式作业启动且排空、33通过、原macOS stdio bootstrap marker JSON未写完即parse一作业红、541未开始。只将真实guardian的该夹具marker改完整temp→rename，父读取、原七例／99源码expect／6秒轮询／20秒整例与实际EOF／SIGKILL／出生身份／全树停止／无关进程及unknown门禁全保，生产port／guardian／公开合同不变。原整文件7pass／118expects／5.64s，原完整默认红和未开始范围仍保留；新冻结完整默认仍须收束，不扩相邻未证故障矩阵或外推阶段资格。

第十三次完整默认实际exit1／242.520s，80正式作业启动且排空、79通过、MCP OAuth Session的自然launcher exit0断言实际收到SIGTERM一作业红、495未开始。原ownedLauncher夹具把有效callback放进尚存活launcher，登录finally local.abort可以先于exited；只改实际child先读已有AS metadata并自然退出，再由external browser fixture提交原callback，原全部九例／断言／HTTP200脚本／PKCE／冷链／alive child清理未知和预算保持，生产取消／unknown策略不改。原整文件9pass／124expects／4.88s；准确红及新冻结完整默认收束归同一进度，不授外部AS／系统浏览器或阶段资格。

第十四次完整默认实际exit1／461.369s，213正式作业启动且排空、212通过、未见扩展Action终态回执一作业红、362未开始。夹具在GET Execution终态后返回较早的Command快照；正式finishAction同事务提交两者，生产语义不改。只重新GET准确原Command并核同executionId／非preparingNextAttempt，原五例／全部88源码expect与30／20／10／5秒、5毫秒预算逐字保持；原完整五例5pass／356expects／3.85s，fixture types／Biome与独立只读审查通过。当前新冻结输入仍须未筛选完整默认，局部绿不追认原红或退出阶段；准确证据归同一[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)。

第十五次完整默认实际exit1／701.996s，410正式作业启动且排空、409通过、child期限一作业原5秒红、165未开始。准确节点观测证实已激活后夹具第二SQLite连接的private UPDATE抛SQLITE_BUSY，尚无handle／Loop／timer，生产unknown／清理拒绝保持。只给该写连接使用正式已有native busy_timeout=1000，原Date.now()+500仍先计算、锁等待计入期限，原全部三例／24源码expect／30分钟断言与5秒预算逐字保持；完整3pass／26expects／1.285s。runtime／execution／事务未改，未重复30分钟或资源参数窗口；新冻结未筛选完整默认仍须收束，准确原红与证据归同一[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)。

第十六次完整默认实际exit1／791.367s，原575正式作业中522启动且排空、521通过、原架构策略一作业红、53未开始／六exclusive未启动，原child期限和此前修复范围通过各自作业。runner自测重复使用已完成Terminal的原label，初始523／522统计已只读校准522／521，raw日志与原收据不变。仅将三处MCP证据内部类型按准确coverage改语义名，去两标识符替换即逐字恢复原三文件；持久v1—v4 wire／严格decode／公共union／原策略及原断言全保，不新增策略例外。原完整策略文件6pass／45expects／1.238s、根及Agent types／Biome和独立审查通过，复用原stdio语义证据；新冻结完整默认仍须收束，准确红和统计保全归同一[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)。

最新实际 macOS MCP 失败定位到正式停止结果消费者：原 owned stdio 已停、Job终态保存，但新增观察字段被 rigid 两字段检查拒绝，原重连因而 unknown／新连接未尝试。现重连执行与冷 Query 共用原 v1—v4 closed codec，严格绑定原身份／结果版本／摘要，观察 unavailable 保原固定原因，远端停止和资源资格不扩大。完整17项重连及源码外 Native 全连接／刷新／重连／下一Model独立Tool审批／一次效果／正常退出／冷GET通过；其他真实默认失败只修正夹具的准确终态或审批交接，历史退出超时保留有限观察和原预算。原失败与未筛选完整集成结果归[当前回归进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11默认-task-完整回归的父子时序)，RSS／完整观测、Windows Shell原合同与后续Actions、§35／最终退役／阶段资格仍独立保留。

前一切片的冻结输入第五次未筛选完整默认实际exit1／307.66s，122任务启动、121通过、Native长历史1失败、453未开始；上述MCP消费者及相邻完整用户链在该计划通过，不代wholeDefault。该次历史业务完整后原75秒driver余2.784秒，未取得自然退出终态；独立自然退出4.217秒和业务耗时差不能证明该红已修复。有限观察与原红保留，不放宽预算或删断言。该已验证MCP切片已按现有授权本地交付，之后历史重复解析修正与当前集成状态见本节首段，整体阶段门禁未闭合。

MCP 与 Web 切片后已按原默认计划进入本机集成收束验证。实际三个 planned Task 场景暴露夹具的父任务提前完成与单槽 Provider 循环等待；只在真实 SQLite 计划登记后、取得 Model 槽前协调原父子时序。下一次完整默认又发现 Native Plan driver 将已 accepted、尚未退出 pending 的原 Files 卡交给严格 Planning helper；当前加强原等待，核同一审批 ID 的接纳和视图交接。第三次真实失败确认原 parent/child fixture 把 `task_wait/interaction` 早返回当成 child 完成；现同样在槽外等准确原 carrier Command 终态。生产来源／审批／资源守卫、全部原断言和预算保持。准确失败、完整默认结果和依赖归[当前回归进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11默认-task-完整回归的父子时序)；该验证不代未闭合资源、平台、完整能力审查或阶段退出。

macOS MCP切片收束后，实际源码核对发现Web正式目录仍调用旧身份便利reader，不能消费已提供的activity，也未兑现时间排序／完整详情／键盘浏览。当前已切到原完整Browser activity reader并复用原公共Tooltip，保原Cookie身份、全页快照、只读及取消／迟到隔离，完整工作区／会话目录用户链按本机DOM／实际Core与冷恢复HTTP／IAB证据收束。准确原失败、原断言保全、14完整文件84项及最多五项依赖归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11web-完整工作区与会话目录)。新消费者不依赖RSS或Win/Linux才能实施；原Windows Shell合同guard、RSS／完整观测、后续Actions平台实证及§35审查／最终退役／阶段完整回归继续未闭合，37partial、wholeDefault／wholeV13／phaseExit=false。

macOS 正式 MCP stdio 的原真实失败优先切片现按源码修复启动准备收尾：控制关闭、零 bootstrap attempt 的原目录清理，以及 bootstrap 已 attempt 但回复未确认的准确标签撤销保首因与 unknown。原七整例、共享 Shell 和独立 installed 默认 Source／SDK Tool／取消／Service退出／维护恢复的完整用户链按本机证据收束，旧 negative-PGID 退役保持。准确原失败、必要新回归、正式隔离调度与最多五项剩余依赖归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-stdio-完整连接与正常退出)。它不依赖 RSS 收集即可实施，但不解除 RSS／全观测、Win／Linux实机、Windows Shell原合同guard、§35独立审查／最终退役／完整阶段回归门禁；37partial、wholeDefault／wholeV13／phaseExit=false。

Windows真实跨代码安装／冷回退的下一源码缺口现已实施：同release job的准确Terminal／Native供统一caller，原837a2b8c源码自身两builder且11项锁输入／Core基线逐字相同，actualAgent／candidate／clean commit不同而同0.1.0。Terminal原A任务、live选择B、B新任务、冷回退A的完整B输入与继续原任务、最终B零重放；Native四基础窗口／三明确任务后从B installed CLI恢复新Store并第五窗口冷读／单次保数据卸载。原前驱已支持DB9，因此这条链不计DB9旧代码拒绝或已发布T029。原同代码、TUI／POSIX／默认计划和预算保持，新1140000ms统一绝对截止只对应完整用户链的物化／版本／维护／收尾，不形成独立长期测试目标。源码与本机公开Runtime plain／sealed完整读取、类型／CI守卫只闭合本片接线，Windows/Linux实际验收依用户安排交后续Actions；RSS／全观测／Shell原合同guard、§35／最终退役及阶段完整回归保持未闭合。准确源、原断言保全与最多五项剩余依赖归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11windows-真实代码升级与冷回退正式调用者)，37partial、wholeDefault／wholeV13／phaseExit=false。

Windows managed Native 的正式安装／版本选择／维护恢复源码缺口现已接入：四个稳定 C／compiled Bun 前门、closed marker 与双层完整使用权；C→Bun→Electron 两跳原创建证书和全部原文件准入先于 Main 窗口／Profile／SQLite／Service，登记调用以 expected candidate 拒绝版本漂移。原文件／private transfer／子进程关闭未知保同次调用使用权，双 prefix 登记保全部 EX；卸载删除管理树而保独立数据。真实 Windows 构建、窗口、原历史／普通任务、版本切换／新 Store 维护恢复，以及 Win/Linux 完整资格仍待重构后；原 RSS／完整观测直接阻 P6／§35，不是上述独立源码的前置。准确范围、真实失败、当前最多五项依赖与完整文件验证归[当前 Native 进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10windows-managed-native-正式安装与可信启动源码)，37 能力仍 partial、wholeV13／phaseExit 仍 false。

Windows 正式Daemon的下一源码缺口现已接入：当前SID私有pipe／原record与process HANDLE，正式`kite.exe server`及`--server`沿同一HTTP调用者；父与实际Daemon各持完整candidate使用权，未知native关闭保活。原安装qualification增加B启动／Web→回退A仍复用B→共享完整任务→busy拒绝／明确cancel→原实例实际dead／新A原完整冷结果→正常stop／双EX，保持原120秒、所有原断言和独立维护链。Windows native资格仍未执行，Native完整加载前准入源码已由上段接入，Shell-MCP／PTY及完整平台资格继续待实施或验收；原RSS／观测独立阻P6／§35，不作为这些源码实现的前置。最多五项入口／验收及准确验证范围归[当前Daemon进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10windows-正式-daemon-与原实例版本交接源码)，37能力仍partial、wholeV13／phaseExit仍false。

Windows managed Terminal 的正式安装／版本选择及配对消费者已接源码后，当前独立维护缺口继续沿原 owner 实施：GC已接原 READ/DELETE HANDLE、完整 EOF/hash／实际双时间、精确 FR/FA、原对象删除及 strict Close 保 Profile EX；正式 `kite.exe` qualification要求 busy→backup/inspect/status/restore/status/GC→新 Store 原完整冷读零重放。前门只核近期／引用保留，过宽限删除由公共 Windows维护用例只推进维护时钟；原生尚未执行，不提前退出P6／§35。完整验收与不超过五项实际依赖见[当前维护进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10windows-安装版离线维护与-gc-源码)。

正式Native的公共扩展完整动作／查询／通用结果／再次操作消费者已沿§14.6／§26.7进入“会话工具→扩展能力”，复用公共schema表单、PublicView、原持久caller和DB9／v18兼容。真实HTTP、原组件、Node维护与安装版原页面取得对应证据；此前普通启动／任务、完整正文／历史／后台与相邻正式调用者的未过滤完整默认actual0，原661文件／522唯一主任务全部通过，包括6项exclusive，4251 regular输入与Git前后全等。准确原失败、修正和收束证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10普通任务完整默认收束与剩余退出依赖)。该结果只闭合当时冻结范围的能力集成回归，不充当后来改动的完整默认或整体V1.3退出。

当前退出条件在P6／§35汇合：①默认installed CLI／TUI／Native的连续普通任务、Shell与child后台工作之原macOS RSS、八轮／九点和完整资源资格；②当前制品必要的平台／维护／已发布样本资格，包括新增DB9的适用旧代码实际拒绝；③前序满足后的§35独立迁移审查、最终旧路径退役及阶段完整回归。①的未闭合不构成②中独立安装、版本切换和离线维护实现的前置；按§30.2继续推进不受影响的完整用户能力，保原增长算法、真实失败和资源未知，不重复已闭合的参数对照。具体源码缺口、用户入口和验收归[当前进度](unified-agent-refactor-v1-progress.md)。回归只作相应能力和阶段收束门禁，不另列长期目标。

Windows installed TUI 下一完整源码缺口已迁入 current-SID 私有记录端口：原九份数据与 codec／容量／冲突／零重放规则保持，验证探针和发布 Close 未确认保原 Profile SH／数据 EX。release job 的同一稳定前门现必须分别消费独立 Terminal／登记 Native，真实 ConPTY 核任务、全文／思考、导出、准确取消、草稿、正常退出、冷读及卸载保数据。源码／macOS 适用原测试／CI 守卫只闭合本片接线，不授原生或阶段资格；Windows/Linux 实机按用户安排交后续 GitHub Actions。准确范围及最多五项剩余依赖归 [TUI 进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11windows-installed-tui-私有持久化与正式调用者)。真正跨代码、Shell 原合同 guard、RSS／完整观测、§35／最终退役及阶段完整回归仍未闭合，37 partial／wholeV13／phaseExit=false。

正常卸载可选Terminal后的Native升级与维护自身关闭未确认的保锁已按实际源码修复，正式安装和包内维护消费者沿原完整文件验收；具体五项依赖及本轮25整文件范围归[安装与维护进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10安装升级与维护关闭所有权)。DB9真实旧代码拒绝／当前原GET完整查回及installed明确rollback→Native原Store消费者已按原完整文件取得本机限定证据，原complete腿保留，准确输入与真实失败归[版本与恢复进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10db9-版本切换与安装版维护恢复)。这两项不再列为当前macOS未实施缺口；原资源、P6平台／完整维护／依赖独立、§35审查／最终退役／阶段完整回归与P7适用发布责任门禁保持，不提前退出阶段。D08首发前仍无适用的新基线published样本，不把T029样本缺失作为上述独立实现的前置。

恢复后TUI／Web完整Context正式读取已修正当前Store与历史出处的错误比较；实际A→B备份恢复后的首次／冷HTTP和Cookie读取保原完整结果、原ID／revision／出处，零Model／Job重放，当前Store／Session和分页守卫保持。原DOM／相邻开发PTY与真实恢复reader分别证明其范围，18项／350断言通过；准确生产红、修正和四项剩余依赖归[Context恢复进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后完整-context-正式消费者)。此局部正式消费者交付不替代上述P6／§35／P7门禁或阶段完整回归。

恢复后TUI `/background` 的原任务目录、完整输出和child日志也已按真实源码缺口修复：目标保当前准入及原Job/definition/version，真实Execution/Run核原Model血缘，历史只读且不产生停止申请。实际A→B两次冷HTTP/Ink、两个原完整PTY和三个原UI单元文件65项／613断言通过；原PTY测试字节、断言与预算保持，fixture只接公开getRun。修复前业务失败、标签正常换行观察及五项有用户入口的依赖归[后台恢复进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-tui-后台任务完整读取)。RSS/观测保持P6/§35门禁，不构成独立恢复能力实现前置，不提升37能力partial或整体退出状态。

Native恢复Files的Main消费者也已核真实原Run/Execution出处，完整文件变更、read/write/edit工具路径和普通消息路径不再把原Store等同当前准入。默认Files→公开Fork→backup/restore→两次冷Service/Node取得真实原diff、当前文件目标和零重放证据；相邻完整Main/DOM共29文件110项／998Bun断言通过，原断言/预算保持。原来源跨项目仍只读，保存结果摘要不额外保整正文。准确红绿输入和整窗口/实际编辑器等资格局限归[恢复文件进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-native-文件历史与当前文件入口)。后续Web恢复plain/sealed完整Model正文也已接当前Cookie/Core reader的原来源证明，实际A→B两次冷mountWebPage与原完整相邻作业22文件122项／1605Bun断言通过；当前共享foreign缺省、完整EOF/hash与错源拒绝保持。准确真实失败、复制/关闭/切换、原身份零重放及JSDOM范围归[正文恢复进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-web-完整-model-正文)。正式根server与kite web的现行Terminal→Daemon→可信Web资产路由已按实际源码核对，owner旧描述同步，不据此次页面修复新增宣称调用者切换或最终退役。P5完整消费者资格、P6完整维护/平台/客户端依赖独立、资源、§35审查/最终退役/阶段完整回归及适用P7责任保持。

默认制品SHA保留小文件原读取，大文件复用buffer读至EOF；唯一核心图标包已内联原Desktop产物，保exports／CSS／React和准确许可，原内容核验及使用权保持。Native完整历史固定高水位发布，同次读取保有限页大小；正文同范围保留，范围变化仍清理。长普通文本采用相邻Text节点并保grapheme、全部字符和原排版，code／pre不改；临时IPC／DOM定位观察已退役。原完整Model／Fork及相邻调用者全部原断言和预算保留，具体实现边界归[Desktop owner](../../apps/desktop/README.md)与[UI owner](../../packages/ui/README.md)。37能力保持partial／wholeV13=false；Win／Linux仍依用户安排留重构后Actions，本地授权不扩至push／PR／发布。

恢复后的Native Context明确Include也已接原Core合同：新的上下文Command绑定当前B，准确原Job/revision及完整result source保A，只有用户后续明确新Run才消费，旧Job不重放、自动consume守卫保持。真实公开A→B、正式Context DOM→有限bridge→Main→SDK/Core及cold核验，与原完整Main/shared/Core/活动Include窗口六作业26文件137项／1337Bun断言通过，原窗口另15Node；其disabled键盘失败仅补同预算actionability前置，原断言与期限保留。准确红绿、范围与当时四项依赖归[Include恢复进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-native-context-明确纳入原结果)。

同 Session 的恢复压缩原 Model input 快捷入口已移除错误 Store 等式，保原 Session scope。实际 NativeDesktop 父回调／NativeCaller／公开 Core，经真实压缩、A→B、确认后完整原输入及元数据、Close／迟到选择取消与两次冷建，五个唯一原完整作业28文件105项／1027Bun断言通过；原 Electron 压缩与 Model 输入窗口保原范围和预算。准确业务红及三项依赖归[压缩输入恢复进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-native-压缩原输入入口)。这些具体恢复消费者缺口已闭合，RSS／观测、完整P5／P6安装／维护／平台／客户端独立资格、§35审查／最终退役／阶段完整回归与适用P7责任仍未闭合；不重新比较RSS参数或提前退出阶段。

恢复后的正式 TUI 主会话与 sealed Fork 完整 Model 读取/思考/已加载导出也已移除当前 Store 与原出处的错误等式；实际公开 A→B、两次冷 Service/Client、Ink Ctrl+O/Ctrl+T 及原正式 Terminal 大正文 PTY 各取得对应证据。六个唯一原完整作业34文件230项/2312Bun断言，Root TSX 与八 workspace 类型门禁保留；没有据局部结果退出阶段，准确红绿/清理及复用范围见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-tui-完整-model-输出与导出)。

长自主任务按现行[执行手册](../handbook/features/execution.md)收束本轮源码缺口：主Run移除来源请求累计256限制，保完整定义/输入对应的来源与当前真实来源门禁；默认检查点内批量捕获不跨检查点缓存。原Run接续移除全部历史累计4096拒绝，保全历史canonical摘要/CAS、原planned identity与未知效果守卫，以私有有限页穷尽原Model/Tool来源；child新Run30分钟和原after_turn授权保持。真实默认装配257次Files／18个完整原来源请求／两次冷历史及4096真实效果后的公开cold resume均通过，原累计guard/历史叶子各取得准确业务红并精确还原。Worker改用每事务一次setImmediate宏任务，原公平性/strict close/语句释放保持；未修复或重测RSS。19个唯一原完整文件90项／7222断言、完整输入/Git/资产冻结，三次hot期限失败和新增fixture授权期望错误均保留。当前仅该完整连续任务/安全明确接续范围闭合；正式installed全客户端资格与阶段退出未提升，源码、证据及当时四项用户入口/验收归[长Run进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10长-run-完整来源与原任务安全接续)。P6必要平台/完整维护资格、原RSS/观测与前序满足后的§35独立审查/最终退役/阶段完整回归保持，不把单次测试窗口列为长期目标。

正式TUI恢复后的 `/context` 明确Include也已闭合当前源码缺口：snapshot/view核当前B准入，保原A Execution/revision/完整结果，新Command绑定准确selection，idle零Model且后续明确新Run才消费，active保准确目标及原安全checkpoint守卫。公开A→B、真实Ink `/context`/`i`、正式CLI helper/Service/Core与两次cold只读取得1项62断言，原完整管理分片/公共Context/Core active文件合计四个原作业13文件96项728断言，原文件前缀/断言/预算保持。原controller叶子的准确业务红和fixture观测失败均保留，当前调用者有限审查未发现正确性阻塞；它不替代installed恢复PTY或§35完整独立审查。准确输入和三项剩余依赖归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-tui-context-明确纳入原结果)，37能力仍partial、wholeV13/phaseExit仍false。

正式Native回退的登记一致性缺口已独立修复：双prefix EX内先完整预检仍由原nonce持有的既存Terminal，再发布active；已知损坏保三份原选择／登记字节，修复后原前门可继续读取并明确回退。两个原完整文件11项／137断言通过；有限fixture不冒称真实损坏窗口或跨prefix崩溃原子性，缺失目标独立回退和其他Native归属保持。长Run真实失败、最多五项依赖及本地提交范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10-native-回退发布前校验)。原P6／§35资源与完整维护／平台／独立审查／最终退役／阶段完整回归、适用P7门禁保持。

Windows managed Terminal 的独立安装、current/previous切换、rollback和保数据uninstall现已按实际源码接入：native前门在Bun初始化前清五环境键，固定compiled verifier及全候选原对象；paired父/实际Service各持自己的SH与文件pin，外置selection/use协调保过卸载/重装，删除whole verify沿同一DELETE-purpose owner。原bootstrap A保留，B仅变指针；物理依赖展开保真实解析边，原Bun不改，新PE副本只封闭已有loader字段。源码和本机控制流/布局邻接不计Windows原生通过；未验MSVC/ACL/PE/实际安装、完整维护GC、Daemon/Native/PTY/跨代码及原RSS/观测门禁保持。最多五项用户能力与真实依赖归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10windows-managed-terminal-安装与版本切换源码)。37能力partial、wholeV13/phaseExit仍false；Win/Linux按用户顺序留重构后Actions，本地不dispatch。必要阶段完整回归在真实收束点执行，不把本片测试或操作列成长期目标。

Windows stdio MCP 的当前源码缺口已沿同一正式 Source／SQL connection Job／Tool caller 接通，创建前 Job 归属、原 HANDLE／FILETIME、完整 pipe、实际 guardian reap 与严格关闭证据使用独立 closed v3，Darwin v1／v2 与 cold no-replay 保持。准确范围与最多五项依赖归[当前 MCP 进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10windows-正式-stdio-mcp-完整连接源码)。后台 Agent 本身在同一 Runtime／Store，无 Windows OS-child guard；其调用 Shell 时仍依赖尚缺的真实文件权限后端，不能用 MCP Job 解除 Shell 拒绝。正式安装／版本切换／维护源码不受 RSS 观测门禁阻断，但实机完整消费者、原资源、§35 审查及最终退役仍未闭合，37 能力 partial、wholeV13／phaseExit=false。

Profile Workflow 的原目录只读投影及正式 verifier 接线已沿源码缺口完成：准确 Profile 来源保 canonical cwd 和完整相对依赖／忽略资源，原 Workspace 独立决定写范围；macOS 默认 verifier 迁入完整 coalition，Linux 使用准确私有祖先链／只读来源及 gate 前严格封存源码。原 private／coordination、来源写入／改名／native exec-map 保护保持，普通 Shell 与固定补偿不取得该例外。真实 macOS leaf、正式 Service 及受影响八个完整文件66项／770断言通过；Linux 内核／installed资格仍未取得，37能力 partial、wholeDefault／wholeV13／phaseExit=false。准确红绿、边界和最多五项下一退出依赖归[当前 Workflow 进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10profile-workflow-原来源与正式-verifier-迁移)，RSS／观测不重测、不阻独立源码实现，仍直接阻P6／§35／最终退役。

Linux正式Source stdio的独立direct-program／namespace owner、真实SDK transport、closed v4及默认Service调用者已接源码，原声明／审批／SQL／完整结果与cold不重放合同保持；新wire等待竞态、取消业务写错误和原seal FD unknown关闭门禁已按必要审查闭合。本机控制流六项／47断言、原封装独立整文件一项／60断言及相邻原生命周期通过仅证明其范围；Linuxnative／installed／全部消费者、非macOS正式Soak、原RSS／观测及§35／最终退役／阶段完整回归仍未闭合。最多四项依赖及全部原红绿归[当前Linux MCP进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10linux-正式-stdio-mcp-完整连接源码)，37能力partial、wholeDefault／wholeV13／phaseExit=false，Win/Linux按用户顺序重构后Actions，本机无dispatch。

上述非macOS正式MCP Soak调用者源码现已迁入同一Source／SQL connection Job／SDK和cold原结果，直接stdio adapter诊断回退删除。原v2合取保持，v3／v4核同平台和完整原native身份连续性、原root实际exit7、严格树／资源关闭及原C／E／Run／output／reference／cursor／零Provider；formal缺交接拒绝，原生unknown不被相邻fixture清理改写。本机完整文件与准确失败归[当前调用者进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10三平台-mcp-正式-soak-调用者迁移)；Win/Linux原生／installed、原RSS／完整Runtime观测、§35审查／最终退役／阶段完整回归与适用P7仍未闭合，37partial、wholeV13／phaseExit=false。本片不重复参数或资源实验，不dispatch或扩大本地提交授权。

Linux持续普通任务的正式default caller现已从Darwin-only限制迁出，沿同候选的两Service／20Session／Files／required Task／detached Shell完整链，以closed continuous v3严格消费原ready reference与terminal namespace proof及两Service有限v2资源收据。Mac v2与原工作量／取消／冷读零重放及450秒／八outer／九点门禁保持；Linux内核／installed完整用户链仍pending，不能据此解除P6或§35／最终退役。源码、限定本机验证与最多五项下一退出依赖归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10linux-持续普通任务的正式调用者迁移)；安装／真实版本切换／维护恢复仍按实际源码独立推进，原RSS与观测缺项不成为这些源码实施的前置审批或重复实验目标。37partial、wholeDefault／wholeV13／phaseExit=false。

Windows Native 的完整安装用户链现已补正式 release 调用者源码：准确候选先完整 build／verify／smoke，再零参数稳定前门运行真实页面任务，A 存活时选择 B 保原版本，普通菜单退出后 B 冷读、rollback A 冷读，包内 CLI 恢复新 Store 后再次 Native 冷读及保数据卸载。原 Job 成员 HANDLE／FILETIME、实际 Main／Service 退出、未请求 Terminate 与双层 EX 均为必需；系统 UIAutomation 不增加产品调试参数。合成 B 只核同代码选择，Windows 原生／真实跨代码及 Win/Linux 完整资格仍未执行。当前完整源码／有限验证、保留的原失败和最多四项依赖归[安装调用者进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10windows-native-正式安装版本切换与维护调用者源码)；RSS／观测、Shell 原合同门禁、§35／最终退役和阶段完整回归保持，37 partial／wholeV13／phaseExit=false。

### 30.3 第一条执行闭环

原会话工具的通用交互只读历史已沿原公共页和原卡组件接入，历史附件不取得当前审批资格；当前职责归 [Native owner](../../apps/desktop/docs/session-controls.md#原交互记录只读历史)，准确窗口与读取证据归[历史进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原交互记录只读历史)。这不提升完整 PC、全部恢复、资源退出、独立审查和最终退役的状态；37能力仍partial。

第一条生产语义闭环必须是：

```text
明确 disposable profile
→ SQLite 基线与一个 DbWorker
→ 从独立目录/已打包 fixture 注册 counted-tool
→ createSession + acceptCommand
→ startRun + 固定模型响应
→ 统一执行入口：allow/deny、plan、dispatch、真实调用计数
→ 消息/Execution/Command/change_event 提交
→ 关闭 Runtime 和进程
→ 新进程只读打开
→ 查回同一个命令、同一次工具结果、同一终态；不再次执行工具
```

随后将同一链路接到真实 HTTP/Client/SSE，不重写运行逻辑。继续添加取消、两个 Service 与薄 Desktop 观察入口，再接真实 Shell/子 Agent。

不能先把所有旧代码包装成 HTTP；也不能等 16 张表和全部维护功能“完美完成”才运行一次任务。建库 schema 可以先具备必要关系，未使用的复杂查询/迁移工具不提前铺开。

### 30.4 早期性能与稳定性条件

P2 起测试双 Service、固定模型流、多 Session、反复切换、一个慢消费者，并记录受理/owner/Worker/SSE/渲染分段延迟。P3 加入真实后台输出、父等子、取消与存储故障。使用 §33 的参考目标，不将它们当作所有机器保证。

超过目标时先定位同步阻塞、长事务、队列与输出写放大，不以取消任务、提高隐藏超时或减少正确性持久化冒充修复。未获得多会话稳定证据之前，不扩张更多业务能力。

### 30.5 过渡与旧路径删除

旧引擎可作为独立测试/历史入口暂留，正式新 profile 只由新实现写入；不得旧新双写、自动 fallback 或同一运行双引擎。

每条旧入口记录：消费者、替代切片、等价/修正行为测试、最后一个消费者移除时点、删除阶段。允许复用叶子算法和平台实现，不允许将整套旧 Host/Kernel 包进一个“临时 adapter”作为新 Runtime 的长期底座。

机械重命名与语义变更分开提交。先替换真实调用，再删除旧导出、alias、脚本、结构性测试和过时文档引用，最后在实际制品中检查无 legacy 引擎和旧传输。

---

## 31. 可分派工作包、依赖与交付格式

### 31.1 工作包总表

保留 W01—W20 的总体编号以方便迁移原进度。A/B/C 是同一工作包的阶段切片，不是新增项目、包或治理层。依赖以本表为准，旧版 W15 后置、W10 必须等待所有文件能力等依赖被替换。

| ID    | 范围与依赖                                       | 实施内容                                                                                                                                                                                                          | 最低证据                                                                           |
| ----- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| W01   | 无；只读基线与 docs/tests 规划                   | 实际 HEAD、工作树、能力/调用/旧测试映射；关键故障复现；区分保留/修正/退役；核对计划/required 验证、父可见子审批、适用项目指令刷新这三项既有语义；R01—R10 纳入覆盖表                                               | 每项用户入口有归属；复现不成功如实记录；不得用文档检查代替运行                     |
| W02   | W01 初步覆盖                                     | 四共享库/应用骨架、exports、依赖规则、HTTP schema 生成入口；不全仓改名                                                                                                                                            | 构建与依赖图；根入口无 I/O；client/UI 不带服务器依赖                               |
| W03   | W02                                              | `ai` 模型接口、保留适配算法、固定模型/流/错误替身                                                                                                                                                                 | tool ID、partial、取消、usage、错误与重试层契约                                    |
| W04   | W02、W15-A                                       | 新 profile、16 表基线与约束；直接扩展动作的条件可空 Run；operationKey 复合唯一；加入操作原 Store、根工作取消边界、权威子 Interaction/父投影、contextSelectionId 和持久变化高水位的必要字段/索引，不新增业务专用表 | 原库零写入、建库竞争、非法跨 Session 关联、单前台约束                              |
| W05-A | W04                                              | DbWorker、中立查询/事务；create/accept/start/plan/dispatch/finish/正文与通知最小闭环；写事务校验 expectedStoreId；start/create/dispatch 与取消/删除共享条件；支持原 command 精确撤销、必要约束引用和子决定接纳    | 真 SQLite 提交/回滚/未知回执；Worker 不随 HTTP abort 终止                          |
| W05-B | W05-A、W10-A                                     | 自有数据/Artifact 引用接口、ensure/get operation、动作回执；原身份查询；恢复原计划 originStoreId 不改标，缺失 operationKey 返回不可核实；派发先后与原 command 回执关联可测试                                      | 同 key 去重、冲突、意图提交后崩溃；不添加业务专用事务                              |
| W06   | W03、W05-A、W10-A                                | 唯一 Loop、Session 短控制入口、输入边界与结束检查；cancelCommand 与输入消费/Run 创建的交错；必要计划/required 验证不得降级为建议，成功终态精确核对依据                                                            | counted-tool 经 SQLite 完整运行、关闭重开；引导/结束竞争不丢输入                   |
| W07   | W02、W15-A；真实运行接 W06                       | Service HTTP、认证、bootstrap 身份/兼容响应、schema；handler 只调用公开 Agent；Store 写入前置条件、command.cancel/result.include；父入口子审批授权；未来 SSE cursor 必须拒绝                                                    | 真 loopback、错误 profile/API/必需 capability 零业务访问、GET 无副作用、202/最终结果分开、无 `/rpc` 旧包装                      |
| W08   | W05-A、W07                                       | Client 连接/重连接准入、SSE、快照、命令查询、scope 水位与未知内容 envelope；原写意图不跨 Store 自动重试；只知 commandId 也可取消；游标上界与 64 位无损检查；Rewind 显式纳入                                                        | 真网络断流/回放/reset/丢响应；单页快照不推进全局 cursor                            |
| W09   | W05-A、W10-A                                     | 文件与 Artifact、引用、输出分块/排空/预算、文件基线条件                                                                                                                                                           | 真文件、CAS、原子发布、大输出；关键回执不被输出丢弃掩盖                            |
| W10-A | W03、W05-A、W15-A                                | 普通 Tool 统一调用，必要授权、身份、进度、终态、基本取消；排队后最终取消/删除/授权和已启用必要条件复查；模型/Action 真实决策来源的有限新鲜度条件，内置与外部共用                                                                 | 外部 counted-tool allow/deny/cancel；故障时无非法派发；Loop 未完成也可单测执行入口 |
| W10-B | W06、W09、W05-B                                  | 完整 Interaction、取消域、嵌套资源、Job 生命周期；安全停止例外；父投影子审批的决定/接纳/派发分离；准确取消 command/根工作；单串行键→单模型或进程槽的固定顺序与不支持组合拒绝                                      | T050—T068 相关场景；存储故障真实进程停止；attached/detached 规则                   |
| W11-A | W02                                              | OS 锁与最小平台监督试验；profile/Session 使用权端口；维护锁命名空间位于可替换 profile 外；初始化/打开/恢复均使用同一对象，真实第二进程覆盖切换窗口                                                                | 当前平台实测；FD 继承/锁释放；其他平台不以 mock 冒充                               |
| W11-B | W11-A、W09、W10-B                                | Shell/PTY/输出/进程组与所需 native 复用；公开 adapter 接入；许可排队取消与失败释放；适用共享 Workspace 键跨 Service 一致；禁止多键及槽位反序取得                                                                  | 正常 cancel、父 EOF、Service 强杀、后代清理、长期 Shell 资源冲突                   |
| W12   | W02、W05-A                                       | 默认装配、配置优先级/JSONC 无损编辑、凭据与有效配置快照；UI 消费由后续 W18-B 负责，不是 W12 前置                                                                                                                  | 错配置保留、外部编辑冲突、脱敏、可选能力失败局部；P1 可用显式测试配置              |
| W13   | W06、W10-B、W11-B                                | Job/child Session/统一子 Loop/结果交付/追加输入；迟到后代创建受取消边界约束；子审批父展示/子接纳；后台结果和自动续轮绑定原目标上下文资格                                                                          | 父等子不堵控制；父结束子继续；可靠 operation/延迟任务与恢复窗口                    |
| W14-A | W05-A、W07、W11-A                                | 双 Service 普通会话 owner、pump、正常空闲命令交接、观察                                                                                                                                                           | OS 锁真竞争；受理/释放所有交错；冻结不抢占；P2 开始                                |
| W14-B | W14-A、W13、W15-B                                | 带后台的根执行组、跨实例能力检查、旧回调排空；跨 Service 原 command 撤销与取消意图不要求抢 owner；冻结恢复后仍不得派发已撤销/旧根工作                                                                             | 后台保 owner、不同扩展版本拒绝、关闭一个 Service 不影响另一个                      |
| W15-A | W02；与 W03 并行                                 | 最小公共扩展/执行类型、注册与命名冲突；独立 fixture 工程；公开类型包括固定 Store 操作来源、精确取消与有限必要条件引用；不暴露 SQL/内部 State                                                                      | 不依赖 SQL/HTTP/内部 State；公开 types 可编译；counted-tool 单独构建               |
| W15-B | W05-B、W10-A、W08                                | 扩展数据/operation、作用域基础、Action/Query/公共展示通道；mini-review；可执行计划来源由宿主保存；旧备份缺 key 不再当首次 ensure；Action/Query 区分历史读取与执行资格；无模型 Action 重新准备不虚构 Run/模型请求                                             | 真 HTTP 通用命令、查询和结果；不增加 review 专用核心路由                           |
| W15-C | W15-B、W13、W14-A                                | 组合、卸载/升级、版本/Fork 数据行为、独立制品与未见样本；缺失 required 实现不解除义务；Rewind 后不隐式重放旧结果；旧可执行计划复制不自动授权新执行                                                                | E04—E14 对应证据；不为样本加入核心特例                                             |
| W16   | W12、W15-B                                       | Skills/MCP 与既有可选策略迁移；按需发现/连接/目录更新；将现有计划批准/required 验证/准确 waiver 迁入必要约束通道，不增加全局强制 Review                                                                           | 原能力覆盖、同一执行路径、资源释放、无新增 Agent 类别                              |
| W17   | W06、W09、W15-B                                  | Context/压缩/人工与自动触发/Fork/Rewind/导出；目标范围的新鲜度有限复查（新增/同尺寸改写/删除/无关变化），模型重新决策、Action 重新准备；Rewind 默认隔离旧 pending 与自动续轮、显式选入来源                                                       | 历史保留、请求来源、策略组合、失败不半提交、扩展状态规则                           |
| W18-A | W08、W15-B                                       | CLI 最小交互与薄 Desktop 观察/通用动作入口，不重做 UI；202 仅 commandId 时 Ctrl+C 精确撤销原工作，Store 变化不自动重发，不选当前其他 Run                                                                          | 错误启动目标/接口明确拒绝、兼容重连；多会话切换、未知内容、mini-review 使用、断线不取消；P2 开始                        |
| W18-B | W18-A、W12、W13、W16、W17；W15-C 兼容结果        | 全量 TUI/Desktop 现有管理能力与只读 Web、私有草稿；当前计划/验证/waiver 和父会话子审批的实际 UI 链路；旧结果隔离提示与显式选入操作                                                                                | 能力映射逐项闭合；事件与执行事实分离；不永久 stub                                  |
| W19-A | W04，W02 后平台预试验可先行                      | 实际引擎信息、旧数据样本/迁移 fixture、备份骨架、资源定位试验；提前制作备份后发生而副本中缺失操作的外置计数 fixture；验证稳定锁与恢复来源保留                                                                     | 测试新旧目录隔离；基线样本可保存；三平台风险清单                                   |
| W19-B | W19-A、W14-B、W18-B、W15-C                       | 维护/备份/恢复、制品、更新/卸载、PATH、版本配对及实际 bootstrap/HTTP 身份一致性；恢复保持外部锁对象、排除备份锁文件；原命令/计划来源不改标；真实第二进程和跨备份去重验证                                                                          | 真安装包、恢复换 storeId、未知任务不自动跑、运行制品不被覆盖                       |
| W20   | 每个切片同步接入，不作其前置；最终收束依赖 W19-B | 故障/性能/演进矩阵、旧路径删除、支持范围与发布报告；§32.10 的 R01—R10 子场景逐项映射 T/E，报告文档补齐与产品通过的不同状态                                                                                        | T/E 实际证据、legacy 消费者清零、完成/未验证明确区分                               |

### 31.2 防止工作包依赖循环

关键构建次序：`W02 → W15-A → W04 → W05-A → W10-A → W06`。公共契约先建立，执行入口先能单测，再接 Loop；不让“Loop 等工具完成、工具又等完整 Loop”的依赖互锁。

W11-A 的锁/平台试验不等待 Shell 全功能；W14-A 的多 Service 普通任务不等待全部后台子 Agent。W15-B 的通用动作/查询先服务简单完整功能，W13 后再验证嵌套任务，不反向成为 Loop 的前置。

W18-A 不等待所有设置页/后台管理页完成，但必须走真实 Client/HTTP，不能用 renderer 假数据代替当前阶段应该测试的路径。

### 31.3 每次 Code Agent 的任务单位

一次任务以一个工作包切片和一个可运行行为为中心。建议依次交付：失败场景/fixture → 最小实现 → 真实边界测试 → 实际调用者切换 → 旧入口删除或明确保留原因 → 更新证据。

不得以“写完所有接口、空包和文档”作为第一轮成果。W01 完成初步映射后，在环境允许时继续 W02/W15-A/P1 的可执行代码；不是不断产出下一份规划。

如果被真实依赖、权限、平台或无法核实的语义阻塞，记录最小事实、具体缺口和失败日志；不谎报通过，不为过测试绕开关键边界。独立切片可继续，未通过依赖的上层功能不得标记完成。

### 31.4 并行分工

核心 schema/迁移、Loop 语义、公开 HTTP schema、组合根各有一个集成 owner。其他开发者/Code Agent 通过公开接口和分离目录交付；不得多人同时重写一个巨型 Runtime 协调器。

可并行的是模型适配、平台风险试验、外部 fixture、HTTP/Client 薄入口、独立工具、UI 通用展示与测试资产；需要语义集成时由对应 owner 合并。临时 worktree/分支可用于隔离工作，但不得覆盖用户现有修改，未经要求不 push/merge/发布。

接口变化可以在同一提交同时修改 owning module 与调用者，不为每次内部实现增加人工审批。对已冻结公共契约的变化，必须附相关兼容与第二消费者测试。

### 31.5 最小进度与证据格式

建议维护 `docs/plans/unified-agent-refactor-v1-progress.md`，它记录状态，不重新定义架构。能力映射使用一份 TSV/JSON，字段见 §29.5。证据日志放到测试输出目录，不把模型响应、凭据和全部会话正文写入公开进度。

每个交付至少记录：

```text
工作包/切片与实际 commit：
本次行为及非目标：
新增/修改/删除文件：
公共接口与核心语义变化：
已替换调用者与仍保留旧入口：
运行的命令、fixture、平台、退出码与证据路径：
通过 / 失败 / pending / 不适用及理由：
未验证的真实模型、平台与制品：
下一个可执行切片：
```

本文所有初始工作包状态均为 pending。文档完成、类型检查通过、测试文件存在、单个 mock 成功，都不能替代对应的运行证据。

---

## 32. 验收测试矩阵

以下 **T001—T114 为基础待实施场景，§32.6 的 E01—E14 为演进待实施场景，共 128 个场景 ID**；不是已运行或通过的测试数量。单元测试、真实 HTTP、真实 SQLite、多进程、OS 强杀、实际安装制品分别提供证据；抛异常不能冒充断电验证。每项报告需记录 commit、平台、fixture、步骤、断言、日志路径与结果。

### 32.1 架构、扩展与能力装配

| ID   | 场景                   | 必须成立的断言                                                                                                                          | 证据类型  |
| ---- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| T001 | 客户端依赖图           | client/UI 构建不含 Agent、SQLite、Hono Server 或 native 执行依赖                                                                        | 构建/静态 |
| T002 | Agent 根入口           | import 不打开数据库、扫描工作区、启动进程或联网                                                                                         | 单元/进程 |
| T003 | 没有业务 Agent 类别    | 生产控制流无 Coding 类别/专用预设；相同循环可运行任意工具组合                                                                           | 静态/行为 |
| T004 | 无工具 Agent           | 只装模型即可完成普通对话，不要求 Shell/Skills/MCP 初始化                                                                                | 集成      |
| T005 | 外部新增工具           | 从独立扩展制品调用；仅新增扩展/配置，不修改 Loop、核心状态、专用 HTTP 路由或基础 DB schema                                              | 扩展契约  |
| T006 | 新增模型适配           | 不修改 Session/Execution 调度；流、取消、usage 与错误契约通过                                                                           | 契约      |
| T007 | 内置与外部工具同路     | 均经过验参、权限、派发记录、取消与结果提交                                                                                              | 集成      |
| T008 | 扩展命名冲突           | 装配明确报冲突，不静默覆盖在途实现                                                                                                      | 单元/集成 |
| T009 | 扩展初始化失败         | 只回滚本扩展资源，不关闭其他已成功能力                                                                                                  | 故障注入  |
| T010 | 作用域与共享连接       | 关闭一个会话不释放其他会话仍引用的连接/资源                                                                                             | 集成      |
| T011 | 在途工具时升级扩展     | 已有调用绑定旧实现；新定义到下一安全边界生效                                                                                            | 竞争测试  |
| T012 | 撤销工具权限           | 新派发被拒绝；在途按可取消能力处理，快照不扩大权限                                                                                      | 安全/集成 |
| T013 | observer 异常/慢速     | 当前观察者可禁用/丢弃；执行结算不等待 UI                                                                                                | 故障/负载 |
| T014 | 必要授权钩子失败       | 相关动作不能执行，不退化为允许；包含 §7.3 的必要计划/验证条件：旧批准、failed/missing/inconclusive、跨 Run 证据与错误 waiver 均不得通过 | 安全      |
| T015 | Skill 含脚本或越权指令 | 加载不执行脚本，不授予额外文件/网络权限                                                                                                 | 安全      |
| T016 | MCP 目录变更           | 新 Step 才使用新 schema；旧调用不换实现，历史可读                                                                                       | 契约/竞争 |
| T017 | MCP 不支持取消         | 显示取消未确认而非伪造远端已停止                                                                                                        | 契约      |
| T018 | 扩展记录升级/卸载      | 只影响自有内容；未知版本与卸载后数据保留                                                                                                | 兼容      |
| T019 | 扩展 UI 缺失/无效      | 通用占位能阅读，核心执行与数据不受影响                                                                                                  | UI/集成   |
| T020 | 同步阻塞扩展诊断       | 不能把 Promise timeout 误认成代码被抢占；隔离策略与实际行为一致                                                                         | 进程/负载 |

### 32.2 数据、消息、上下文与兼容

| ID   | 场景                    | 必须成立的断言                                                                                                                                         | 证据类型    |
| ---- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| T021 | 新 profile 初始化       | meta、表、迁移记录同事务；旧 Kite 文件零写入                                                                                                           | SQLite/文件 |
| T022 | 两个进程同时建库        | 仅一条有效基线，不留下半初始化库                                                                                                                       | 跨进程      |
| T023 | 同 Session 多活动 Run   | 唯一约束拒绝第二个活动前台，等待状态仍占前台                                                                                                           | SQLite      |
| T024 | 关系与可空 Run          | 有 runId 的 message/execution/interaction 不得跨 Session；直接扩展动作的空 runId 满足 §6.4 而非绕过关系校验                                            | SQLite/事务 |
| T025 | 顺序与 BigInt           | 消息、输出、游标超过 JS 安全整数边界仍不舍入/乱序                                                                                                      | 契约        |
| T026 | 流式正文与控制 revision | part 更新不使无关调用身份失效                                                                                                                          | 并发        |
| T027 | 内容重复提交            | 基于对象 revision/块 seq 去重，不重复追加文本或输出                                                                                                    | 事务        |
| T028 | 业务事务中断            | 业务行、回执与通知一起回滚                                                                                                                             | 故障注入    |
| T029 | 新版本读取已发布旧样本  | 语义、顺序、附件与扩展内容正确；不是最新代码自造假旧库                                                                                                 | 兼容        |
| T030 | 未知展示 Part           | 占位、保留原内容，其他会话和已知历史可读                                                                                                               | 兼容/UI     |
| T031 | 旧客户端改标题          | 不覆盖未知未来字段/内容，也不触发全库迁移                                                                                                              | 兼容        |
| T032 | 未知关键执行格式        | 历史尽量可读，仅相关恢复被限制；不误当普通指令；恢复缺必要约束实现时只限制相关派发/成功终态，不能将 required 视为 optional                             | 兼容/安全   |
| T033 | 损坏 JSON/缺附件        | 如实局部错误，不回写空内容或伪装完整                                                                                                                   | 故障/读取   |
| T034 | 只读历史操作            | 模型/工具调用计数为零，不自动 recover 或压缩                                                                                                           | 集成        |
| T035 | 上下文压缩失败          | 旧上下文仍可解释，不形成半生效摘要                                                                                                                     | 故障注入    |
| T036 | 压缩后模型输入          | 引用覆盖范围正确，历史保留，所用摘要与工具快照可追溯；包含 §13.7 的目标范围新增/同尺寸改写/删除/审批排队变化；刷新前旧副作用计数为零，无关目录不误阻塞；模型重新决策，依赖同类来源的无模型 Action 重新准备且模型调用数为零 | 上下文回归  |
| T037 | Fork                    | 新历史来源明确，不复制活动进程/审批/未知副作用为可执行任务                                                                                             | 集成        |
| T038 | Rewind 后新输入         | 原历史不删除，后续 seq 不复用，不重跑过去工具；Rewind 原子隔离旧 pending 结果和旧自动续轮；显式纳入仅增加新输入，不重跑工具；断言模型来源 ID           | 集成        |
| T039 | 配置损坏/外部编辑       | 保留原文并报冲突，不当空配置写回                                                                                                                       | 文件/竞争   |
| T040 | 配置并发改不同字段      | 通过版本核对合并/冲突，不丢未知字段或注释                                                                                                              | 跨客户端    |
| T041 | 凭据与导出              | 命令、日志、快照、SSE、导出无凭据正文                                                                                                                  | 安全/制品   |
| T042 | 草稿关联失效            | Session 删除/版本升级不静默清空未提交草稿                                                                                                              | 客户端/兼容 |

### 32.3 执行、取消、后台任务与恢复

| ID   | 场景                     | 必须成立的断言                                                                                                                              | 证据类型     |
| ---- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| T043 | 同命令同内容重试         | 回原结果，工具/Run 创建计数不增加；同一原 Store 的幂等成立；跨恢复不得改 expectedStoreId 自动再受理                                         | 集成         |
| T044 | 同命令不同内容           | 冲突，原记录不被覆盖                                                                                                                        | 契约         |
| T045 | HTTP 响应丢失            | 使用同 commandId 查询，不换 ID 自动重做；增加恢复前已执行但备份中无命令/结果：旧 ID 重试拒绝且外置工具计数不增加                            | 网络故障     |
| T046 | 派发前持久记录           | 无 plan/dispatch 依据时真实工具调用计数为零；createJob/child/startRun/markDispatching 复核同一取消/删除边界；等待许可后取消先提交时零派发   | 故障注入     |
| T047 | 不完整模型工具参数       | 不从 partial/失败流派发工具                                                                                                                 | 模型契约     |
| T048 | 多工具并行乱序完成       | 真实完成顺序与模型结果源顺序各自正确                                                                                                        | 并发         |
| T049 | 普通工具已知失败         | 返回可解释错误，不自动停止其他会话/重试副作用                                                                                               | 集成         |
| T050 | 等待期间追加输入/取消    | 控制队列仍可处理，不等待子任务退出才消费；只有原 commandId 时可取消 accepted/排队输入；owner 冻结不妨碍受理账本撤销，不能转向其他活动 Run   | 并发         |
| T051 | 完成落在登记等待窗口     | 复查条件避免丢失唤醒                                                                                                                        | 确定性调度   |
| T052 | 父等待占满执行槽         | 父不持子必需许可；无递归并发配额死锁；首版多串行键/模型与进程槽双持有零占用拒绝；串行键→单槽固定顺序，排队取消/提交失败释放                 | 负载/调度    |
| T053 | 后台启动调用 vs Job      | 启动工具成功后 Job 可以仍 running，不提前当完成                                                                                             | 集成         |
| T054 | Job 创建后响应丢失       | 原调用查回同 Job，不创建第二个子 Session/进程                                                                                               | 故障注入     |
| T055 | 父 Run 正常完成          | 后台 Job 继续；UI 同时显示回复完成与后台数量                                                                                                | 进程/UI      |
| T056 | 子 Agent 与主循环        | 同一 Loop 运行，不存在独立子引擎或隐藏轮次上限                                                                                              | 静态/行为    |
| T057 | 子任务无 UI 完成         | 结果、pending delivery、内部提示均可持久查回                                                                                                | 跨进程       |
| T058 | 重复后台完成             | 不重复纳入上下文，不重复创建自动续轮；Rewind 后重复旧完成通知不恢复交付资格或新建续轮                                                       | 故障/幂等    |
| T059 | 多个子任务同时完成       | 正确合并/顺序消费，唯一前台约束成立                                                                                                         | 并发         |
| T060 | 父已结束且 manual        | 结果待处理，不暗中发起收费模型请求                                                                                                          | 行为         |
| T061 | 自动继续与用户新工作竞争 | 仅一个前台；因果 ID 去重，结果不丢失；与 Rewind 再竞争：旧 contextSelectionId 的未应用自动命令拒绝；先启动的活动 Run 不允许静默 Rewind      | 竞争         |
| T062 | cancelRun                | 沿 attached 边取消前台树，不误杀 detached 后台 Job；根全停止仍覆盖它们；取消先提交后 attached 后代创建/子激活不得开始；后来独立新工作可开始 | 取消树       |
| T063 | cancelExecution          | 取消目标与 attached 后代；兄弟和显式 detached 后代继续；准确原工作身份结算，迟到子创建不能越过有效祖先取消；detached 仍遵守根边界           | 取消树       |
| T064 | cancelSession            | 取消该执行组，不取消其他根 Session；覆盖已有 accepted 工作及未来旧因果后代；迟到 detached Job 不漏过，新明确工作不被永久封死                | 取消树       |
| T065 | 已取消后的迟到成功       | 不复活 Run；真实外部效果仍以证据保留；派发依据先提交时按真实效果/确认收敛，不声称取消回滚外部动作                                           | 竞争/恢复    |
| T066 | 停止未确认               | 保留 unknown/请求停止事实，不以超时伪造已停止                                                                                               | 故障         |
| T067 | 事务提交后通知前崩溃     | 结果可读、通知可补发、工具不重复执行                                                                                                        | 真实进程强杀 |
| T068 | 工具已执行但回执前崩溃   | outcome_unknown，不自动重跑                                                                                                                 | 真实进程强杀 |
| T069 | 模型流中进程崩溃         | partial 保留为未完成，工具参数不被继续误用                                                                                                  | 真实进程强杀 |
| T070 | 恢复等待中的审批         | 仍可回答，双界面同答案幂等/不同答案冲突；权威子请求→父可见投影→父回答落库→子接纳；多个子审批独立，崩溃重启不重复派发，迟到批准不复活        | 恢复/并发    |
| T071 | 父删除与子结果竞争       | 不重建已删除会话，不自动续轮                                                                                                                | 竞争         |
| T072 | 大输出/保留预算耗尽      | pipe 继续排空，截断说明与必要退出结果明确                                                                                                   | 进程/负载    |

### 32.4 多进程、HTTP、SSE 与客户端

| ID   | 场景                        | 必须成立的断言                                                                                                                                                           | 证据类型          |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| T073 | 两个 Service 同会话 start   | 唯一 owner 与前台，不靠内存互斥假装跨进程安全                                                                                                                            | 跨进程            |
| T074 | 不同 Session 并行           | 没有全局 Run 执行锁，DB 短写锁不变成长任务锁                                                                                                                             | 跨进程/负载       |
| T075 | owner 冻结                  | 不按心跳超时偷锁；命令 pending 状态可见；冻结时接受对原 command 的精确撤销，解冻后不得开始；已派发目标仅报持久取消意图，不虚报停止确认                                   | OS 进程控制       |
| T076 | owner 退出但远端工作未核实  | 不自动接管和重做相关副作用                                                                                                                                               | 跨进程/恢复       |
| T077 | owner 锁 FD 继承            | 外部 Shell 不意外继承锁；父退出不会因子 FD 永久占锁                                                                                                                      | 三平台进程        |
| T078 | 释放 owner 仍有 Worker 提交 | 先排空/拒绝旧写入，generation 不被越过                                                                                                                                   | 竞争              |
| T079 | 跨 Service 命令与正常交接   | owner 处理输入/审批/取消；空闲释放交错不丢未开始命令；不同扩展版本可见拒绝而非无限 pending；接收实例只改命令账本/取消意图，不借取消抢执行 owner；精确目标不随新 Run 变化 | 跨进程/交错       |
| T080 | 跨 Service 观察             | 持久变化可见，内存唤醒丢失后仍能补齐                                                                                                                                     | 故障/同步         |
| T081 | 快照与 SSE 建立间写入       | 没有漏更新，重复按对象 revision 去重                                                                                                                                     | 竞争              |
| T082 | ready 高水位                | ready 不推进 durable cursor，不跳过历史补发；建流一致读校验 replayFloor <= C <= H0；未来游标无 ready、无 cursor 提前推进                                                 | 协议              |
| T083 | 单会话新快照与全局流        | 不把页面 H 直接当全局已处理 H，其他 Session 更新不丢                                                                                                                     | 多视图同步        |
| T084 | 订阅范围变化/过滤跳号       | 使用正确 scope 基线，跳号不误判缺失，checkpoint 不提前；用持久全局高水位而非 scope 过滤 MAX 校验上界；裁剪空表不回退 H0                                                  | 协议              |
| T085 | 通知裁剪与 replay 并发      | floor 越过则 reset，不假装已同步                                                                                                                                         | 协议/竞争         |
| T086 | 慢消费者与全局预算          | 只降级该流/新增负载，不关闭 Service 或 Run                                                                                                                               | 负载              |
| T087 | UTF-8/多行/超大 SSE frame   | 解析正确；超限只重置连接，不传播取消；覆盖 0、超过 JS 安全整数、最大正 64 位、负数/溢出/未来 cursor 与合法快照并发写入                                                   | 协议模糊测试      |
| T088 | 网络断开/取消历史读         | Runtime 工作持续，已受理 mutation 不被 request.signal 取消                                                                                                               | 网络故障          |
| T089 | 快速切换会话/窗口刷新       | 旧响应不覆盖新选择；Service 和后台任务不受影响                                                                                                                           | 桌面/终端系统测试 |
| T090 | 恶意 Host/Origin/无 token   | 拒绝业务请求，开发代理不能提升到写权限                                                                                                                                   | 安全              |
| T091 | 公共伪造 internal 完成      | source/owner/status 不可由 HTTP 构造；公共 child mutation 不得直接批准；父入口不能伪造 child/Run/Execution/主体/revision                                                 | 安全/契约         |
| T092 | renderer IPC/扩展 HTML      | 无任意 URL/JS/本机路径执行，token 不泄露                                                                                                                                 | 桌面安全          |
| T093 | 超大请求/IPC 批次           | 413/分页/拆批只影响当前操作，不杀 Service                                                                                                                                | 回归              |
| T094 | SSE 空闲与停机              | 正常长流保活；停机主动收束而不无限等待                                                                                                                                   | 真实 HTTP         |

### 32.5 迁移、备份、故障与发行

| ID   | 场景                       | 必须成立的断言                                                                                                                                           | 证据类型              |
| ---- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| T095 | Worker 崩溃/SQLITE_BUSY    | HTTP 可诊断，回执未知可核实，不盲目重发 mutation                                                                                                         | 故障/负载             |
| T096 | 磁盘满/只读 core 与停止    | 暂停新副作用、缓冲有界；对本 owner 已知句柄可执行 §11.5 安全停止，不伪造持久取消成功                                                                     | 文件系统故障/真实进程 |
| T097 | 核心文件物理损坏           | 如实标 profile 不可用并保留文件，不切空库                                                                                                                | 损坏样本              |
| T098 | Blob 发布后事务失败        | 只留下可清理孤立文件，不出现成功悬空引用                                                                                                                 | 故障注入              |
| T099 | 多进程并发迁移             | 锁后重读 journal，步骤只执行一次                                                                                                                         | 跨进程                |
| T100 | 迁移中断                   | 步骤与 journal 同进退；已发布 checksum 不被篡改                                                                                                          | 进程强杀              |
| T101 | 兼容加法迁移与旧 writer    | 旧 prepared statement 可恢复，未知字段不丢                                                                                                               | 多版本制品            |
| T102 | 破坏性迁移遇到活动 Service | 维护延后，不强杀任务或破坏现有连接；维护锁位于可替换数据外；第二进程在目录切换期间不能换同名新锁绕过                                                     | 多版本/进程           |
| T103 | 备份期间新增输出与 GC      | 一致副本引用全部存在，GC 不删除备份需要的内容                                                                                                            | 并发维护              |
| T104 | 恢复 staging 失败          | 现有数据仍保留，有明确可恢复切换记录；恢复进程崩溃各窗口保留外部 journal；后续入口不因 profile 暂缺而建空库，仍走相同维护锁                              | 维护故障              |
| T105 | 恢复成功                   | storeId 改变，旧游标失效，不自动跑备份中的活动工具；旧 expectedStoreId 写拒绝；原计划来源保留，备份后执行但副本缺 key/planned 的操作不重做；备份锁不发布 | 恢复/协议             |
| T106 | 旧版本访问未来基础格式     | 先识别后拒绝危险写入，不改 journal 或新建空库                                                                                                            | 多版本                |
| T107 | Desktop 与独立 CLI 选择    | 显式版本受尊重，默认注册优先规则和实际 PATH 一致；选定 profile/制品与 bootstrap/HTTP 身份不符时拒绝业务访问                                                                                                         | 安装制品              |
| T108 | 更新中的活动终端包         | 不覆盖在用文件、不混用不同 Service，未来启动切换；重连接复核实例与接口范围，不换 profile 或重绑定旧写意图                                                                                                         | 更新制品              |
| T109 | 卸载 Desktop               | 独立入口恢复且用户数据/草稿不被默认删除                                                                                                                  | 卸载制品              |
| T110 | paired 父退出 vs 网络退出  | 前者清理所属工作，后者继续；显式 Service 不随普通客户端退出                                                                                              | 三平台进程            |
| T111 | 实际 SQLite 引擎           | 版本/sourceId/修复资格记录来自发行二进制，不只看 package.json                                                                                            | 三平台制品            |
| T112 | 签名/路径/权限/native 资源 | 安装后可定位 Worker、锁和进程适配，不依赖源码树；错误 API major/缺必需 capability 拒绝业务访问，兼容组合与可选缺失保持局部可用                                                                                                          | 三平台制品            |
| T113 | 长时混合负载               | 固定 fixture 下无双执行、无无界增长，延迟与资源指标有报告                                                                                                | 压力/浸泡             |
| T114 | 旧路径最终退役             | 正式入口无 legacy 引擎、旧 carrier、旧 State writer 或自动 fallback                                                                                      | 静态/制品/行为        |

### 32.6 Architecture Evolution Test：E01—E14

T001—T114 保留为基础行为矩阵。以下 14 个演进场景检验完整接入、改动半径、组合、删除、版本与交付；不是要求生产运行每次动态检查架构。测试报告中的 pending 不等于通过。

| ID  | 测试                 | 主要断言                                                                                                                                                           | 必要证据                           |
| --- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| E01 | 核心冻结后的普通接入 | 新能力只新增实现/配置/资源/测试；不增加核心业务名分支、基础表或专用路由                                                                                            | 修改清单＋静态依赖＋真实调用       |
| E02 | 第三方独立工程       | 仅公开制品/exports/SDK 能构建运行，不读取 Kernel State、SQL 或源码别名                                                                                             | 源码树外的打包运行                 |
| E03 | 完整功能链           | 用户动作→受控执行→自有状态→查询→通用展示→再次操作全部成立；无模型 Action 可调用受控子工具，不要求虚构模型 Run                                                                                                          | 真 HTTP/Client/UI，非前端假数据    |
| E04 | 默认与外部等价路径   | 同能力不同装配来源的授权、记录、等待、取消与结果相同；复杂内置和外部路径均执行 required 条件、准确审批及派发新鲜度校验，按模型/无模型 Action 的真实决策来源处理，不走私有豁免                               | 默认/外部双 fixture；无特权调用者  |
| E05 | 三种删除             | 未安装、有历史缺失、在途停用均局部退化；无基础迁移/历史删除；缺必要实现不解除已登记义务；历史与无关工作可用                                                        | Runtime/历史/UI/取消真实检查       |
| E06 | 组合与嵌套           | 记忆＋压缩＋完成前策略顺序明确；父子不抢同一非重入资源形成死锁；无自触发循环；叶子多资源反序组合被明确拒绝；根取消与迟到子创建、资源等待/派发竞争用 barrier 验证   | 固定调度与资源计数                 |
| E07 | 生命周期故障         | 注册/初始化/异步执行/释放异常局部处理；同步死循环的真实进程影响不伪称隔离                                                                                          | 故障注入＋实际隔离边界说明         |
| E08 | operation 崩溃窗口   | 意图受理/回执丢失/业务状态更新之间崩溃可查原操作；副作用未知不自动重做；包括恢复旧备份丢失后来已执行操作的情况；旧计划缺 key 返回不可核实，不能“新 Store 首次执行” | 真 SQLite＋计数工具＋OS 强杀       |
| E09 | 通知丢失/重复/裁剪   | 可靠工作以持久意图/源事实核实，不靠 Observer 恰好收到一次；无重复推进                                                                                              | 丢通知/重复/持久记录补查           |
| E10 | 新内容穿过所有层     | Store→公开投影→HTTP→Client→旧/无专用 UI 保留语义且不泄密；未知内容不授予权限                                                                                       | 真序列化往返与旧 fixture           |
| E11 | 版本组合             | 旧扩展＋新宿主、同 Store 不同扩展版本的读取/写入/执行支持范围明确；原操作与可执行计划的 Store 来源不因加载新版本/恢复副本而改标                                    | 固定旧制品＋真实共享库/多 Service  |
| E12 | Fork/Rewind 数据     | copy/rebuild/omit 行为明确；外部事实不回滚；活动句柄/授权不复制；Rewind 默认隔离旧 pending 与旧自动命令；显式选入与重启后的模型输入来源保持准确                    | 历史和扩展记录前后对照             |
| E13 | 独立发布             | 支持范围内只更新扩展制品即可使用；在途 drain、资源完整、无隐式宿主重发                                                                                             | 源码树外制品替换测试               |
| E14 | 未见能力样本         | 首批接口固定后另一开发者新增能力；普通接入不改核心，真实缺口局部记录                                                                                               | 独立 diff、测试和 Evolution Record |

### 32.7 三个参考扩展的验收配方

**counted-tool（P1）**：固定模型输出一个调用；允许时计数恰好增加一次，拒绝时为零；已知工具失败不杀其他会话；保存后重启读取时计数不增加；相同 commandId 重试不创建新调用。此处“恰好一次计数”只针对测试中的已知本地路径，不是外部系统的通用恰好一次承诺。

**mini-review（P2/P3）**：只读一份已授权源 Run/结果；动作登记稳定 operationKey，受控分析返回固定 findings；保存自有内容与来源；查询不调用模型；无专用 renderer 可查看摘要与操作；标记操作不创建模型 Run；再次真实分析使用新的显式业务身份。阶段二再调用子工具/子 Agent，验证嵌套审批、取消和恢复。不得将此测试夹带成强制安全审查或新产品门槛。

**deferred-job（P3）**：独立测试执行进程先返回可核实 reference，再延迟完成；支持一种已确认取消、一种仅请求停止/未知；完成结果可重复查询。分别在启动之前、启动之后 reference 提交之前、终态提交之后 notification 之前强杀宿主。未记录 reference 的启动不能被自动视为未发生；记录与真实外部事实一致才能安全核实。

### 32.8 关键交错不使用随机等待冒充证明

引入只在测试中使用的 barrier/故障点：owner 受理/释放、意图提交/派发、结果提交/交付、扩展计划/operation、SSE 快照/建流。由测试驱动各分支，断言调用计数、命令状态、实际执行、输出与持久记录，不只断言没有抛异常。

真实进程强杀与普通异常注入分别报告；mock 不替代阶段要验证的 SQLite、HTTP、OS 锁与进程。时间/ID/模型输出可控制，外部副作用只使用无害临时目录和计数服务。

### 32.9 适用性、证据与阶段

所有 T/E ID 应在能力映射或测试清单关联到负责工作包和测试位置。仅对真正不适用的场景给出理由；“还没实现”不能填不适用。未发布平台可以单独 pending，但不能宣称对应平台通过。

P1 重点 T001—T007、T021—T028、T043—T049 与 E01/E02/E04 的最小部分；P2 增加 T073/T079—T094 对应实际范围与 E03/E10；P3 重点 T050—T072、T095/T096 与 E06/E08/E09；P4/P5 补齐组合、兼容、删除与 E05/E07/E11—E14；P6/P7 完成全部支持范围的制品与负载矩阵。

以上是重点，不免除已提前触及行为的相应测试。例如 P1 已能取消，就不能等 P3 才测试派发/取消竞争。

### 32.10 R01—R10 的确定性交错子场景（沿用并收敛）

以下 R 编号对应本轮十条审查意见，只是**映射标签**，不新增架构层、状态版本或第 129 项顶层测试 ID。将它们实现为所列 T/E 的具名子场景；仍全部 pending。每项同时记录提交顺序、真实调用计数/来源 ID、实际回执与未验证范围。测试计数器位于备份数据单元之外，否则恢复计数器本身会掩盖重复执行。

| 审查项                  | 必须覆盖的具体交错/反例                                                                                                                                                                   | 验收断言与归属                                                                                                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 / 审查 P1           | ①先备份，再执行计数工具并丢 HTTP 响应，恢复旧副本，以旧 expectedStoreId/commandId 重试；②备份已有计划但无 key，后来 ensure 已执行，恢复后再次 ensure；③副本仍 planned，但原系统后来已执行 | 旧写拒绝或 operation_unverifiable，外置计数不增加；计划 origin 不改标。普通同 Store 重试回原结果；独立明确新工作正常。T045/T105/E08；W05-B、W07/W08、W15-B、W19-A/B                                                        |
| R02 / 审查 P1           | 暂停于 Job 创建前、子 Run 激活前、许可取得后/派发前；另一事务先 root stop、cancelRun/cancelExecution 或 delete，再恢复；再反向测试派发依据先提交                                          | 取消先提交则其适用范围内的派发零次；根全停止/删除包括迟到 detached，普通父取消不误禁已分离 Job 的正常推进。反向顺序保留实际结果或未知，不冒充撤回。新顶层工作不被旧 stop 永久阻断。T046/T062—T065/E06；W05、W10、W13/W14-B |
| R03 / 审查 P1           | 仅收到 202/commandId 时取消；owner 冻结后由另一接收方撤销；与 startRun/排队 follow-up 消费分别前后交错；随后创建另一 Run 并重试原取消                                                     | 原输入不再消费，或只停止原回执关联的工作；绝不停止新的无关 Run/后台 Job。旧命令重试仍取消，新独立工作可用。T043/T050/T062/T075/T079；W05/W06、W07/W08、W18-A                                                               |
| R04 / 审查 P1           | 批准 plan v1 后改 v2；required 验证分别 failed/missing/inconclusive/unknown；提交别的 Run/attempt 证据；使用错要求/错版本 waiver；普通重启后移除必要实现                                  | dispatch/finish 适用边界拒绝；准确允许的 waiver 只解除其目标要求且保留 waived，不伪装 passed。无约束普通对话仍可完成。T014/T032/E04/E05/E06/E11；W06、W15/W16、W18-B                                                       |
| R05 / 审查 P1           | 多个子工具同时 pending；父回答已提交但子未接纳时强杀并重启；子取消先于迟到批准；构造公开 child answer 与伪造子身份/revision                                                               | 单一权威 interaction，父卡片准确对应子；合法子接纳后才派发，重复同答案不重复派发；取消/越权/错身份为零派发。T024/T070/T079/T091/E04；W04/W05、W10-B、W13、W18-B                                                            |
| R06 / 审查 P1           | 模型响应固定后或无模型 Action 准备后新增适用指令、同尺寸改写、删除；在审批等待和资源等待中变更；控制组只改无关目录                                                                                              | 旧相关调用不派发并释放许可；模型实际看到新来源并重新决策；Action 重新准备、范围/参数变更使旧批准失效，不自动调用模型或改写幂等绑定。无关变化不误阻塞；记录 FS 非原子边界。T036/T046/E03/E04/E06；W10、W15-B、W17                                                         |
| R07 / 审查 P1           | 维护者持外部排他锁，分别暂停在移出旧 profile、发布 staging、新 Store 提交、journal 完成前后；真实第二进程尝试打开/建库；各窗口强杀维护者后再启动入口                                      | 完成/核实前无法绕过同一锁对象，不能建空库；恢复不发布备份锁，协调键不随 Store 改变；其他 profile 可用。T102/T104/T105；W11-A、W19-A/B                                                                                      |
| R08 / 审查 P2           | H0=100 时请求 1,000,000；过滤 scope 无事件但全局 H0 非零；裁剪到空表；0/大于 2^53/最大正 64 位/越界格式；合法快照 H 后并发提交新事件                                                      | 未来 cursor 拒绝且无 ready，无钳制或跳过真实更新；合法 cursor 从真实持久高水位核对不误拒；不丢精度。T082/T084/T087；W07/W08                                                                                                |
| R09 / 审查 P2           | 两个叶子分别声明 [X,Y]、[Y,X]；单 X + 进程或模型槽耗尽时取消；最终提交失败；真实进程转 Job；两 Service 使用同 Workspace 串行键                                                            | 首版多键/双槽类别明确零占用拒绝；受支持顺序固定、无部分许可泄漏、无反序死锁；实际活进程不提前释放槽。T052/E06；W10、W11-B                                                                                                  |
| R10 / 审查 P2，产品决定 | Job 终态但 pending→Rewind 到启动前/启动后均测；与 consume、自动命令受理/应用交错；重复旧通知；重启；用户显式 include 同结果                                                               | 新上下文默认不含旧 pending 来源 ID；旧自动续轮不启动。保留范围内既有历史可读；显式 include 仅加入准确来源、无重跑。先启动的活动 Run 不能被静默回退。T038/T058/T061/E12；W13、W17、W18-B                                    |

恢复副本与普通重启分别建 fixture；事务异常、真实 OS 强杀、平台锁/目录操作分别报告。验收是约束实际动作，不只是 UI 显示一个错误，也不是新建一段“通过”文案。

### 32.11 V1.3 连接准入子场景

沿用 T107/T108/T112 与 W07/W08/W18-A/W19-B，不新增顶层场景 ID。fixture 在启动前固定所选 profile、配套制品和客户端必需 API 范围，再由真实私有 bootstrap/loopback HTTP 返回以下组合；token 有效也不能代替身份与兼容核对。

此处的零写入断言只覆盖未准入客户端的业务请求。Service 在返回 bootstrap 前按 §18—23 打开/初始化 Store 或执行兼容迁移的写入另行计数与验证，不将其混作客户端 mutation，也不据此豁免初始化定位、锁或迁移约束。新 profile 加不兼容 API 的负例须证明：允许发生的启动写入与被拒客户端的零业务写入可以准确区分。

| 组合 | 必须成立的断言 |
| --- | --- |
| 相同显示名、不同 data-root/profile；错误配套实例/制品；bootstrap 与 HTTP 身份不一致 | 客户端业务对象读取、Session/Command 创建和 SSE 订阅均未开始，其触发的 core 业务写入为零；模型/工具计数为零。错误只影响当前连接/本次启动资源，其他 Service 工作继续 |
| API major 不兼容或缺少必需 capability | 明确拒绝业务访问，不自动换后端/空 profile；用户选择与草稿保留 |
| 同 profile 的兼容 Service；缺少可选 capability；数据局部不可用 | 按支持范围接入；可选功能或 core 数据局部不可用有准确诊断，不误拒全部无关功能，不伪造空列表 |
| 合法重启/重新连接；重连接到错误目标或不兼容 API；同时发生 Store 变化 | 合法实例重新绑定并核对；错误目标仍拒绝。已保存旧写意图不改 expectedStoreId/commandId，不自动重发；新明确意图使用当前合法目标 |

无模型 Action 的新增/等待/重新准备反例归入 §32.10 R06 和 T036/T046/E03/E04/E06，分别断言真实来源、零旧派发、许可释放、授权失效与模型调用计数。

---

## 33. 可观测性、性能与故障作用域

### 33.1 贯通身份

日志/trace 使用 requestId、commandId、sessionId、runId、stepId、executionId、attempt、instanceId、storeId 和 cursor。普通日志只记录元数据和脱敏错误；深度内容导出为用户显式操作。

分别记录：HTTP 接受耗时、owner 处理延迟、DbWorker 排队、事务耗时、模型等待/生成、工具执行/停止确认、输出保存、事件可见与客户端渲染。不能用一个总时间掩盖哪层阻塞。

### 33.2 最小指标

事件循环延迟、活动 Run/Job、command pending 年龄、Worker 队列字节/长度、事务 p95、busy/retry、WAL 大小/checkpoint、输出丢弃区间、SSE backlog/reset、扩展初始化/释放、未知执行数与恢复结果。

指标只观察，不因统计未可用而终止会话。不在每次工具调用执行全库 integrity_check；深度数据库/附件核查属于显式 doctor/维护。

### 33.3 负载 fixture 与建议目标

固定机器/OS/SQLite 引擎、2 个 Service、20 个 Session、可控模型流、同步工具与多个后台 Shell/子 Agent、1 个慢客户端、持续切换/重连，至少一轮 60 分钟浸泡。真实模型测试另列，避免把网络抖动混成本机调度指标。

初始参考目标：控制受理 p95 < 200ms、owner 看见取消意图 p95 < 300ms、跨 Service 变更可见 p95 < 300ms、短事务 p95 < 20ms、事件循环延迟 p95 < 50ms。它们是待测工程目标，不是对所有设备的保证，更不等于外部进程在 300ms 内确认停止。

优化顺序：长事务/同步阻塞→索引和分页→流合并→资源与队列公平性→通知合并。没有证据前不引入分片、巨大连接池、每 Session 进程或默认共享 daemon。

### 33.4 故障隔离表

| 故障                           | 允许影响                  | 必须保持                         |
| ------------------------------ | ------------------------- | -------------------------------- |
| 一个未知 Part/扩展内容         | 该内容展示/对应恢复       | 其他已知历史与会话               |
| 一个工具/Provider/MCP 失败     | 对应调用与依赖工作        | 无关能力、查询和控制             |
| 一个 observer/UI renderer 失败 | 该订阅/组件               | Agent 执行和已保存事实           |
| 协议帧/请求过大                | 当前请求/流 reset         | Service 和全部 Run               |
| SQLite 暂时 busy               | 当前短事务有界退避        | 主线程、取消受理/诊断可响应      |
| core 不可写/磁盘满             | 依赖该库的副作用暂停      | 不伪保存，尽力提供诊断/可读数据  |
| core 物理损坏                  | 该 profile 可能整体不可用 | 文件保留、维护路径、其他 profile |
| Service 进程崩溃               | 本进程活动执行失联需核实  | 其他 Service 不被误取消          |
| 同进程恶意/死循环扩展          | 可能影响整个进程          | 不做虚假的线程/进程隔离承诺      |

### 33.5 评测与确定性回放

回放输入是记录的模型响应、工具结果、时间/ID 种子、命令调度和故障点。断言输入消费、调用次数、消息顺序、取消树、最终数据与通知；回放不执行真实 Shell 或请求模型。

真实模型评测另测任务完成、工具使用、压缩质量、成本与延迟；不能以 deterministic replay 通过就宣称模型能力不退化。保留现有重要案例，用稳定的输入与结果指标比较，不以原内部 State 完全相等为目标。

### 33.6 演进性与交付指标

每个新能力记录既有核心语义改动、受影响职责模块、公共契约变化、基础 schema 变化、宿主同步发布要求、无关能力回归修复范围。不把新增代码比例作为唯一结论：新增千行扩展并在 Kernel 增加一条业务特例仍可能失败。

测试负载除原 §33.3 场景外，还包含扩展动作/查询、自有记录 CAS、operation 同 key 重试、缺 renderer、一个扩展异步失败。扩展查询与模型正文不能挤掉控制/终态，也不能永久饥饿导致无限内存。

原建议延迟阈值仅为固定机器工程目标。P2/P3 已超过目标时给分段报告；P6 的长时混合负载检验稳定性，不以“测了一小时”代替响应性、无双执行、可停止与有界资源的具体断言。

故障归属日志增加 extensionId/definitionVersion/adapterId/operationKey（必要脱敏）和 phase，连接既有 request/command/session/run/execution/store 身份。排障应能判断是模型/工具、扩展策略、执行所有权、存储、传输还是渲染，不将所有异常压成 Session failed。

---

## 34. 文档、开发约束与风险控制

### 34.1 文档体系

本文件是统一设计与实施入口；进度/证据表只记录状态，不重新定义架构。稳定后将当前行为写入包 README、API schema 和产品手册，再把实施计划归档。

旧 ADR 保留历史，但在本轮影响范围内标注替代关系。AGENTS.md 只指向当前入口、测试命令和明确禁止项，不复制几十份长规则。任何开发 Agent 的建议都不能通过引用旧 ADR 静默恢复已退役的架构。

### 34.2 小而有效的自动检查

保留依赖方向、公开 API 生成一致、schema migration 不改写、正式客户端无旧传输、秘密扫描和关键行为回归。删除只为旧包名/固定 State 版本/事件条数服务的检查，替换为相应行为测试。

这些检查在开发/CI/发布执行，不变成用户每次启动或每轮模型调用的全局门禁。不要为了文档完整度阻塞与其无关的正常运行。

### 34.3 主要风险与应对

| 风险                          | 控制方式                                                              |
| ----------------------------- | --------------------------------------------------------------------- |
| 合包后重新产生大核心          | Loop 不 import 工具实现/SQL；核心只有通用事实；外部扩展零核心修改测试 |
| 多 Service 所有权被误删       | W11/W14 单独验证 OS 锁、generation、冻结与父子执行组                  |
| 为“极简”丢弃必要权限/恢复     | 授权、派发意图、未知副作用与取消确认作为不可删行为                    |
| 存储升级再次绑定全产品        | 内容版本局部化、真实旧样本、兼容 writer 测试、迁移只在存储边界        |
| 只搬目录不改交接链            | 每切片记录删除的 adapter/旧入口；新产物不得依赖 legacy 引擎           |
| 过早做插件商城/热替换         | 先稳定本地/固定版本扩展和作用域，暂不做动态全替换                     |
| 参考项目过渡代码被当规范      | 固定源码参考，借鉴原则；Kite 运行行为以本方案与测试为准               |
| 全面重构期间功能退化          | W01 覆盖表与真实客户端回归；明确哪些行为修正、哪些能力保留            |
| 只在 macOS 通过就宣称全部完成 | 平台资格分开；未验证平台明确标记、不发布支持承诺                      |
| 无限持续“设计”                | 先交付 P1/P2 可执行路径，工作包必须输出真实测试与删除结果             |

### 34.4 不应以提示词替代实现

提示词可以帮助模型正确使用能力，但不能保证命令幂等、锁顺序、管道排空、数据库事务、权限或进程清理。模型可以决定是否等待某任务，Runtime 必须保证等待本身不导致死锁。模型可以决定调用工具，执行系统必须保证结果真实可追溯。

### 34.5 每个新增能力的 Evolution Record

使用普通开发记录或 PR 模板即可，不建设独立审批系统。记录以下内容：

```text
能力与用户可见验收：
变化类别：普通扩展 / 通用契约演进 / 产品语义变化
新增实现、配置、依赖与资源：
修改的既有职责模块：
核心语义变化及为什么现有公共 API 无法表达：
公共 SDK / HTTP / 基础 schema / 扩展自有内容变化：
是否要求宿主同步发布：
执行、等待、取消、恢复与数据生命周期责任：
运行了哪些 T/E 测试与真实边界：
通过 / 失败 / pending / 不适用理由：
未知或未验证范围：
```

普通扩展通过：核心语义零修改，完整链路独立可交付，删除后无关能力仍成立。允许新增扩展自己的后端/前端制品、资源与配置；不要把跨包新增当成失败。

通用契约演进通过：真实新运行需求无法用现有契约表达，修改集中在该语义拥有者，已有扩展兼容，并验证第二个相似能力可复用。第一次真实需求促成边界可能合理，第二、第三次相似能力仍穿透核心则需要纠正。

边界失败：业务名字进入核心调度；直接写核心 SQL；每个工作流都有专用事务；客户端必须理解内部 State；一个能力发布要求同步改整条核心链；删除外围能力让所有 Session 失效。

### 34.6 少而有效的自动化

复用现有依赖方向、类型检查、测试与脚本基础，在 W02 调整目标包边界。新增演进测试入口可以是一个 `test:evolution` 脚本和有界 fixture，不另建测试平台。下列路径为目标位置而非当前已存在事实：

```text
tests/architecture/           公开 exports、依赖与核心业务分支检查
tests/evolution/              E01—E14 与 reference fixtures
tests/evolution/fixtures/     独立扩展项目/旧制品/未知内容
```

字段/引用/生成一致性检查在开发、CI、发布时运行，不放入用户每次启动、每个 token 或每次工具调用。不以代码行数阈值、表数量、文档章节数或每轮 hash 全局 State 判断架构健康。

W01 先读取实际 `package.json` 和测试组织，复用/调整已有命令。新脚本尚未实现前不得报告已经运行，旧基线失败不能通过删断言或排除测试变成“全绿”。

### 34.7 权限与实施边界

本文件授权实施目标代码与测试的技术范围，不替代用户对付费模型调用、安装系统依赖、删除正式数据、迁移用户 profile、发布包、push/merge 或部署的明确授权。默认使用临时 profile、无害测试工具和固定模型；无法执行真实平台或凭据相关验证时如实列出。

开发者可以继续局部实施而不不断请求架构确认；需要明确外部授权的动作应停在该边界，不以擅自扩大权限完成测试。不得把缺少某项外部验证等同整个设计失败，亦不得伪称完成。

---

## 35. 正式切换、回退与完成定义

### 35.1 切换条件

功能覆盖表闭合；T001—T114 与 E01—E14 中所有与本次支持范围相关的必要场景有真实通过证据；新 Loop/Store/HTTP/客户端完整连通；参考完整功能与未见样本通过公共边界接入；无遗留正式业务 carrier；升级/恢复和发行包经过对应平台验证。

未覆盖的场景必须说明为何不在本次发布范围，不能默认为通过。类型检查、单个 SQL 示例可执行和文档生成都不能替代这些条件。

### 35.2 回退规则

保留重构前代码分支和旧数据目录，便于定位/使用旧历史，但新基线生成的数据不能交给旧 Store writer。若新版本失败，使用兼容新基线的修复版或明确数据导出/维护方案；不能自动恢复旧备份来伪装无损代码回退。

重构测试可销毁的是明确 disposable profile，不是用户正式数据。每个安装/更新/清理脚本都必须区别临时测试目录与用户目录。

### 35.3 最终完成标准

一个通用 Agent 包可以在无 HTTP 的测试宿主运行；主/子 Agent 使用同一 Loop；工具、Skills、MCP 与扩展只改变能力装配，不改变内核类别。

所有正式客户端通过同一 HTTP/SSE Client；切换、断线、慢消费者和单请求超限不取消执行；配套进程退出与显式停止具有明确清理语义。

SQLite 业务记录独立于内存 AgentState；内容、存储、API 和制品版本不再联动；新版本读取新基线发布过的数据；未知内容局部处理，真实损坏如实报告。

父任务完成、后台存续、子结果交付、取消、崩溃恢复、扩展卸载和多 Service 竞争都有测试依据。外部副作用不被盲目重放，不声称未实现的恰好一次或透明进程恢复。

新增一个普通工具、Skill、MCP server 或结果 renderer，不需要修改 Loop、Session 状态机、数据库基础 schema 或新建业务 Agent 类别。这是“最小内核，最强生态”的首要验收标准。

### 35.4 演进性正式退出条件

除了基础功能与稳定性，本轮还必须有：外部 counted-tool、mini-review 完整功能链、deferred-job 生命周期、至少一个已有扩展制品在新宿主上的兼容验证，以及公共边界固定后的未见样本记录。

普通样本需要核心语义零修改；真实暴露的通用缺口应先局部修订、补兼容与第二消费者测试，再重新冻结边界验证，不能在测试里永久豁免样本的核心特例。

新能力可独立开发、测试、分发；从正式默认装配删除一个可选能力不破坏 Session/Run、其他能力、历史与基础 Store。缺失该能力导致其自身任务无法继续必须明确报告，这不是要求伪造功能仍可用。

最终提交报告同时说明：保留了哪些用户能力、修正了哪些旧错误、删除了哪些运行交接、扩展如何用公共边界交付、仍未验证什么。不得用“四个包”“128 个测试 ID”或“没有类型错误”代替上述事实。

R01—R10 的相关子场景属于上述完成定义；不能仅把正文写入仓库就标为产品已修复。恢复去重、取消线性化、计划/验证、子审批、来源新鲜度、目录锁、SSE 上界、许可顺序和 Rewind 来源隔离均需各自证据。未实现/未运行的子场景继续 pending；保留 D01—D24 不等于忽略这些产品与执行约束。

---

## 附录 A. 公共接口种子与行为契约

本附录是帮助 Code Agent 形成可编译 API 的设计种子，不是已发布或已经运行的 SDK。行为以前文章节为准；W15-A 可以在 owning module 内调整字段名和拆合类型，但不能删除必要语义或用 `any` 暴露核心对象。

### A.1 装配入口与可选默认能力

```ts
const store = await openSqliteStore({ profile });
const runtime = createRuntime({
  store,
  models,
  permissions,
  extensions: [fileTools(), shellTools(), skillLoader(), mcpAdapter(config)],
});
```

根入口不导入并初始化上述可选实现，应用显式装配。无 Shell/MCP/Skill 仍可用模型完成普通对话；无模型仍可读取历史/配置与诊断。正式客户端只走 HTTP Client，测试宿主可直接调用公开 Runtime。

### A.2 最小可持久操作词汇

```ts
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonSchema = Readonly<Record<string, Json>>;

type OperationRequest =
  | { kind: "tool"; toolId: string; definitionVersion: string; input: Json }
  | { kind: "job"; adapterId: string; definitionVersion: string; input: Json }
  | { kind: "agent"; input: Json; configurationId: string };

interface OperationOrigin {
  // 由宿主从原 Command/Run/可执行计划读出，不由扩展把旧计划改标当前 Store。
  readonly originStoreId: string;
  readonly sourceId: string;
}

interface OperationRef {
  readonly storeId: string; // ref 产生时的 Store；恢复时不自动改成当前 Store
  readonly origin: OperationOrigin;
  readonly commandId: string;
  readonly sessionId: string;
}

interface ExecutionSummary {
  readonly id: string;
  readonly status:
    | "planned" | "dispatching" | "running"
    | "succeeded" | "failed" | "cancelled" | "outcome_unknown";
  readonly result?: Json;
}

interface OperationView {
  readonly ref: OperationRef;
  readonly commandStatus: "accepted" | "applied" | "rejected" | "needs_review";
  readonly execution?: ExecutionSummary;
  readonly reason?: string;
}

type OperationLookup =
  | { kind: "found"; view: OperationView }
  | { kind: "not_found"; reason: "absent" | "deleted" | "unverifiable" }
  | { kind: "unavailable"; reason: string }
  | { kind: "store_changed"; actualStoreId: string };

interface ScopedOperations {
  ensure(input: {
    expectedStoreId: string;
    origin: OperationOrigin;
    key: string;
    request: OperationRequest;
    cancellation: "attached" | "detached";
  }): Promise<OperationRef>;
  get(refOrKey: OperationRef | {
    expectedStoreId: string;
    origin: OperationOrigin;
    key: string;
  }): Promise<OperationLookup>;
  wait(ref: OperationRef, options: {
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{ kind: "changed" | "timeout" | "wait_cancelled"; view: OperationView }>;
  cancel(input: {
    expectedStoreId: string;
    ref: OperationRef;
    cancelCommandId: string;
  }): Promise<OperationView>;
}
```

以上类型只展示核心语义。get 的 not_found 不等于从未执行，必须结合 store/删除/保留范围核实；unavailable 不能伪装成 not_found；wait 返回的 view 来自持久事实，超时/取消等待不取消目标。cancel 的 command 回执不是外部已停止确认，实际 API 应另返回 §11 的确认信息。

ensure 的返回前提是 §14.7/§24.3 的来源/Store 检查成功；失败使用既有结构化错误契约，不在跨恢复情况下返回一个“新 ref”。origin 虽在示例中显式传入，宿主必须从 sourceId 对应的持久来源核实，而非信任调用者自报。可执行计划应通过宿主返回的带来源 record 建立 ScopedOperations，不能只传 key 丢失原计划身份。

`kind=agent` 只是调用现有公开子 Agent 工作，不是业务 Agent 类型。子配置由允许的 configurationId 解析，不能提交任意权限；definitionVersion 对工具/adapter 的最终实现绑定，恢复先查询原绑定。

OperationRequest 不接收任意函数与闭包。新增业务动作不新增该联合类型；通过已注册 Tool/Job 实现。真实新的运行机制到来才局部扩展公共契约。

### A.3 ToolContext 与数据范围

```ts
interface ExtensionRecord {
  readonly key: string;
  readonly contentType: string;
  readonly contentVersion: number;
  readonly revision: string;
  readonly executionOrigin?: OperationOrigin; // 可执行计划必须有；纯展示记录可无
  readonly content: Json;
}

type RecordRead<T> =
  | { kind: "known"; value: T; raw: Json }
  | { kind: "unsupported"; contentType: string; contentVersion: number; raw: Json }
  | { kind: "invalid"; rawText: string; reason: string };

interface ToolContext {
  readonly sessionId: string;
  readonly executionId: string;
  readonly signal: AbortSignal;
  readonly operations: ScopedOperations;
  reportProgress(update: Json): void;
  requestInput(request: Json): Promise<Json>;
  readData(key: string): Promise<RecordRead<ExtensionRecord> | null>;
  writeData(change: {
    key: string;
    expectedRevision: string | null;
    contentType: string;
    contentVersion: number;
    content: Json;
  }): Promise<ExtensionRecord>;
}

interface ToolDefinition<Input, Output> {
  readonly id: string;
  readonly version: string;
  readonly inputSchema: JsonSchema;
  readonly resultSchema?: JsonSchema;
  execute(input: Input, context: ToolContext): Promise<Output>;
}
```

RecordRead 在实际实现中复用 owning storage/codec 已有的 ReadResult，不维护另一份同义定义；null 仅表示可核实的记录不存在，存储故障必须独立报错。此处省略的资源声明、授权范围、Artifact、公开投影与错误联合类型必须根据实际消费者补成有限类型，不得直接把 Workspace 全磁盘访问、完整 SQL 或 `runtime: any` 放入 context。data 默认自有 namespace/当前 Session scope；跨 Workspace 数据操作必须显式声明并由宿主验证。

结果需要区分模型可读内容、结构化详情、Artifact 引用与真实执行结论；不允许扩展通过返回值自报 owner、绕过权限或直接写成功状态。示例 `Output` 在实际契约中应收束为该通用结果 envelope。

### A.4 Job adapter 的签名责任

无需现在支持所有未来环境，但实际注册的 Shell/child/deferred adapter 必须实现适用的责任：

| 方法或返回值                    | 必要含义                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| `start(input, context)`         | 仅在宿主记录派发后调用；返回一个可监督的 live handle 与可串行化关联，不代表业务完成 |
| `observe(handle)`               | 单一宿主消费者读取进度与真实终态，不能由 UI 重复消费                                |
| `cancel(handle/reference)`      | 停止已确认/自然完成/请求已发/未知/失败，不以超时伪造停止                            |
| `reconcile(reference, context)` | 可选的显式恢复核实；查询真实外部事实，不能重新 start                                |
| `dispose(handle)`               | 幂等释放已结束或已交还监督责任的本地资源，不隐式取消其他 scope                      |
| 能力声明                        | 是否可取消、是否可核实、适用环境、资源持有时间与定义版本                            |

adapter 不改变核心记录；Runtime 依据返回的真实事实和当前执行身份完成具名提交。在 reference 保存前崩溃允许 outcome_unknown；不得通过在类型上强制 reference 字段“消除”现实崩溃窗口。

### A.5 动作、查询与展示

Action 定义包括 ID、版本、参数 schema、授权/作用域要求与受控 handler。Query 定义包括 ID、输入 schema、输出公共 schema 与分页上限，只得到只读投影接口。

公共展示 envelope 使用 `kind=extension`、extensionId、contentType/version、summary、publicPayload、artifactRefs 和已注册 actionRefs。宿主执行按钮操作时重新校验输入/权限/定义，不自动执行结果里给出的动作。

Action 与 Tool 可以复用业务函数；不可复用的是未经明确归属的执行身份。对外用户命令走 HTTP，执行内子调用走受范围限制的公共 operations，不能让扩展取得 renderer token 或 Service 管理权。

### A.6 本版补齐的现有控制与前置条件

```ts
interface CancelCommandRequest {
  expectedStoreId: string;
  commandId: string;       // 这次取消命令自己的幂等身份
  targetCommandId: string; // 精确定位原工作，不是“当前活动 Run”
  scope: "created_work";  // 默认不扩大成 Session 全停止
}

interface IncludeResultRequest {
  expectedStoreId: string;
  commandId: string;
  sessionId: string;
  expectedContextSelectionId: string;
  executionId: string;
  resultRevision: string;
}

interface ChildInteractionAnswer {
  expectedStoreId: string;
  commandId: string;
  presentationSessionId: string; // Server 从权威请求核实
  interactionId: string;
  expectedRequestRevision: string;
  answer: Json;
}
```

公开回答者不提交 owner、internal 来源或任意 child 关系；宿主由 interactionId 找到准确子 Run/Execution/attempt，按 §10.7 接纳。`scope=created_work` 由原命令类型和持久关联解析到已支持的取消域，不能由客户端随意指定另一个运行目标。

必要准入/完成约束的引用包含：扩展/要求 ID、适用 phase、要求/计划 revision、准确 subject 和证据/waiver 引用。来源新鲜度条件绑定实际决策来源：模型路径引用原模型请求及实际可见来源；无模型 Action 引用原 Command、action 定义及已准备执行描述。两者均保留实际适用的来源/范围、摘要和最近复查依据，由宿主核实，客户端或扩展 payload 不能自报通过。变化后的重新决策/准备沿用既有命令与尝试规则，不改写幂等语义，也不强制模型参与 Action。以上只在已有执行/存储端口中实现有限类型与条件提交；不新增万能规则语言、任意回调事务或按业务名称的核心枚举。

### A.7 不公开的能力

完整 AgentState、任意 reducer、内部 owner 设置、原始 SQLite、任意 async 事务回调、Service shutdown、任意未经装配的执行、全局凭据对象、普通扩展自行构造的“执行完成事件”，均不得作为便利 API 导出。

公开 `agent/storage` 是用于宿主/适配器实现的 Store 端口，不意味着将它注入普通扩展 context。宿主需要的能力与第三方业务扩展得到的能力必须区分。

---
