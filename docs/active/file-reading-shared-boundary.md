# Workspace 文件系统共享边界 — Provider 单入口

状态：active

[项目写回](../../packages/agent/src/jobs/project-commit.ts)在宿主内部使用 [Files](../../packages/agent/src/tools/files.ts) 的固定句柄分块读取与条件发布。逐块检查取消，前后核对版本与摘要。覆盖与回滚大文件时异步核实完整摘要，提交前在固定父目录内同步复核版本。此路径没有固定文件字节上限，不向模型或远端新增文件操作。桌面预览按原授权取数据，原件、会话快照及展示缓存的身份分别核实。

范围：`packages/runtime-spi/src/workspace-filesystem-provider.ts`、`packages/builtin-runtime/src/filesystem/`、`packages/builtin-runtime/src/filesystem/runtime-module.ts`、`apps/kite-service/src/bootstrap/runtime/tool-pipeline-prepared.ts`、五个由 Builtin catalog 投影的 filesystem operation、`packages/builtin-runtime/src/filesystem/preimage-artifacts.ts`、`packages/agent-kernel/src/`、`packages/builtin-runtime/src/model/runtime-context.ts`、`packages/builtin-runtime/src/sandbox/path-utils.ts`
读取时机：修改 `read_file`/`edit_file`/`write_file`、filesystem Provider/grant、preimage/ready/commit、durable freshness、二进制检测、编码处理、换行正规化、runtime context 路径格式、search 遍历与 `.gitignore` 过滤时必读。
验证：`bun test packages/builtin-runtime/test packages/runtime-spi/test packages/runtime-host/test tests/runtime tests/sandbox`、`bun run check:core-boundary`、`bun run check:docs-impact`。

相关：[Agent Note 0111](../../.agents/notes/implemented/feature/2026-08-18-governed-local-provider-seams.md)、[Agent Note 0113](../../.agents/notes/implemented/architecture/2026-08-18-descriptor-relative-workspace-mutation-publication.md)、[Agent Note 0118](../../.agents/notes/implemented/feature/2026-08-18-trusted-workspace-unrestricted-file-access.md)、[Agent Note 0122](../../.agents/notes/implemented/bug-fix/2026-08-18-windows-handle-locked-workspace-mutation.md)、[Agent Note 0131](../../.agents/notes/implemented/simplification/2026-08-24-whole-workspace-sandbox-admission.md)。

2026-10-26 已按用户要求删除除 `apps/kite-cli` 外的旧架构模块。当前实现由[现行 workspace 边界](unified-agent-boundary.md)及各现行 owner 定义；本文指向删除前固定 revision 的源码、旧模块机制和旧测试仅供历史追溯，不再是可运行入口。仍适用的授权、未知结果、恢复、数据保护与发布资格约束继续生效，删除源码不表示这些门禁已经通过。

## 当前统一 Files 与历史 Provider

V1.3 正式 Service 的 Files 工具及检查点恢复沿 `@kite-ai/agent/files`、原 Core 派发和可信 Workspace scope，不调用下方旧 `WorkspaceFilesystemProvider`。共享六工具、完整正文、baseline、预览及 restore／remove 的当前合同归 [Files owner](../../packages/agent/src/tools/files/README.md)。[平台分派](../../packages/agent/src/tools/files-io.ts)现接 POSIX 原 FD 和 Windows x64 原 HANDLE；Windows 不改普通 Workspace 既有 DACL，拒绝 reparse／名称等价绕过，实际原生和安装版资格仍未完成。

`files.write@3` 的 create-only 工作区写入可以在原父能力下逐组件创建缺失目录；不使用 ambient recursive mkdir，不越过链接或本次授权范围，不改已有 ACL。外部新建使用同一父目录校验，覆盖、编辑和 byte recovery 不扩张目录创建范围；新建目录不归文件恢复删除。取得／关闭不确定仍进入原 unknown 而不重放，当前机制、验证和原生 ABI 归上述 Files owner。

当前验证使用[现有隔离 runner](../../scripts/test-plan.ts)，按[默认执行与隔离](../../tests/README.md#默认执行与隔离)独立运行 `packages/agent/test/isolated/files` 及 Service 原 Files／checkpoint 完整文件；Windows 原生用例必须在 actual win32 运行，不因 backend unavailable 而 skip。Windows file flush／目录身份核对不宣称 POSIX directory fsync或断电持久性，来源和 unknown 约束不变。本文下方保留历史 Provider 机制与仍适用的安全经验，不能把旧生产权威或测试当成新入口的运行证明。

## 设计目标

在 Windows/Linux/macOS 三平台下，读取、编辑准备与提交使用同一 Local Provider 解码和目标身份，且任何
Workspace filesystem I/O 都不能绕过 Tool Pipeline 的 durable intent 与 purpose-bound grant。

## 历史生产权威（PS-01 + RM-12）

生产文件能力的唯一 contract seam 是 `@kite-ai/runtime-spi` 的 `WorkspaceFilesystemProvider`，其三个 purpose
隔离入口为 `observe`、`prepareMutation` 与 `commitMutation`。`@kite-ai/builtin-runtime/filesystem` 的
`LocalWorkspaceFilesystemProvider`、grant/evidence、diff 与 descriptor-relative internal helper 是唯一可以为
受治理文件工具导入 host filesystem/native API 的生产 backend。五个 Builtin catalog filesystem entry 只保留 schema、Policy、approval、protected-path 与 ExecutionTraits，不再含
`execute/projectResult`。`kite-builtin-runtime-filesystem` module 是 `read_file/search_content/search_files/write_file/edit_file`
的唯一 Runtime executor owner；为解释已有 receipt，文件工具的持久 provider ID 仍是 `kite-builtin-runtime-git`，
但它不注册 Git 操作。Runner/Controller 只在 durable acknowledgement 后把当前
Tool Pipeline dispatcher 作为 invocation-scoped mechanism 注入 selected environment，不能执行旧
handler、异常 fallback 或双写。原 `file.ts`/`search.ts` 已移到
`tests/helpers/` 中的旧 fixture 只作为差分 oracle，不能被 production 导入，也不是 Provider failure 的 fallback。

```text
read/search:
  invocation + attempt durable ack → observe grant → Local observe → terminal receipt

write/edit:
  invocation + attempt durable ack → prepare grant → zero-write identity/preimage
  → private immutable preimage Artifact → filesystem_mutation_ready durable ack
  → single-use commit grant → Local atomic commit → terminal receipt
```

grant 绑定 thread、turn、Tool Call、invocation、capability revision、effect digest、canonical Workspace、
path-policy revision、JSON-safe file boundary、approval summary、完整 operation 与 TTL，并以 canonical
binding digest 检测同进程 identity drift；它不是密码学 authenticity。Runtime 的 `searchBoundaryDigest` 与
protocol 的 `protectedPathRevision` 保留字段名；文件
工具按 [Agent Note 0118](../../.agents/notes/implemented/feature/2026-08-18-trusted-workspace-unrestricted-file-access.md) 固定空的 path-name deny/allow projection，其 digest 仍进入 intent/grant。purpose 不匹配、
过期、重复消费、取消、Workspace/path/operation/identity/preimage 漂移均 fail closed。commit 会在写入前重新
捕获 no-follow/followed/nearest-existing parent identity。Unix commit 从已 pin 的 ancestor descriptor
逐段使用 no-follow `openat`/`mkdirat` 创建 parent，并以同一 pinned parent descriptor 完成 exclusive temp create、
`unlinkat` cleanup 与 `renameat` 发布。Windows 则按 [Agent Note 0122](../../.agents/notes/implemented/bug-fix/2026-08-18-windows-handle-locked-workspace-mutation.md) 以 `CreateFileW` 打开 ancestor/parent 的
non-reparse directory handle，并排除 `FILE_SHARE_DELETE`；temporary sibling 的写入、flush 与 `MoveFileExW`
replacement 全程处于这些 handle 锁定的目录内。两条路径都不回退到未经 pin 的 path-based rename。
最后一次 identity 重验前发现 hardlink、symlink swap 或 stale preimage 保持零文件写入；final check 后的
parent replacement 在 Unix 只会影响 lexical terminal evidence，在 Windows 则被 directory handle 拒绝。
跨平台 Builtin catalog/Harness 回归必须断言 Local Provider 的正常 mutation 成功；Windows 额外断言 final-check
hook 内 parent rename 被拒绝，且 MSYS2 `/C/...` path 在捕获 target identity 前转换为 native path。Windows
canonical Workspace identity 比较大小写不敏感，避免 `realpathSync` 的 display-case spelling 与 boundary 的
normalized spelling 使同一目录的 sealed grant 错误失配。

`read_file` 只有在成功 terminal receipt 提交后，才把 actor、lexical/canonical target identity 与 content
的 digest-only observation 写入 Runtime。`edit_file` 在 prepare 后读取同一 actor、同一 lexical target 的
最新 committed observation：缺失返回 `read_required`，content digest 与 preimage 不同返回 `stale_read`。
Parent、child 与 sibling actor 不能互借 freshness。mutation 成功后提交新的 observation。Runtime 不保存
filesystem 正文、grant 或 filesystem intent/ready 中的原始路径；preimage 正文只在 owner-only 私有
Artifact 中。既有 `tool.queued` arguments 与 `tool.finished.resultMeta` 仍可包含已经投影给模型的路径，
但它们不构成 Provider grant、target identity 或 freshness authority；旧 rewind checkpoint 只是
best-effort 次级投影，不授权 commit。

## 路径与身份防御

### 三层防御

```
第 1 层（主防线）
  runtime-context.ts: Workspace 用 Windows 原生格式展示；
  POSIX 路径提示仅限 shell_execute，明确说明 file 工具用 Windows 路径。
  subagent/tool-adapter.ts: Workspace 与 CWD 共用 resolve(input.workspace) 的规范绝对路径。

第 2 层（Provider identity）
  Local Provider 将 operation path 解析为 lexical/resolved/canonical/no-follow identity，
  并按 sealed pathScope 与 canonical Workspace 验证；Tool Pipeline 绑定 protected-path revision。

第 3 层（shell 输出清理）
  shell.ts: normalizeMsys2PathsInText 正则替换 stdout/stderr 中的 /X/... 路径。
  防止 shell 输出中残留的 MSYS2 路径被模型学习。
```

### 单一边界 `LocalWorkspaceFilesystemProvider`

读取、search content、mutation preimage 与 commit stale 检查共享 Local Provider 的 decode/identity 规则；
禁止 production 调用方自行导入旧 `readTextContent` 或 filesystem adapter。

五个 filesystem catalog entry 没有旧执行器；Builtin Runtime executor 把结构化 operation 交给 Host 注入的唯一
Pipeline dispatcher。普通读取可以把 Workspace 外路径密封为 `pathScope=external_read`；敏感 external
`read_file` 或任何 external recursive search 必须先完成模式感知授权：Full 直接授权、Auto 三态审查、其他
模式 exact approval。该 scope 只允许 observe，
不能进入 prepare/commit。Workspace 外 mutation 只有在 Policy 已批准且 sealed operation 为
`pathScope=approved_external` 时可由 Provider 接受。Workspace 内 mutation 使用 `workspace_only`，Workspace
物理位置和 `.git`/`.env`/`.ssh`/`.agents` 等名称不产生第二次拒绝。Provider 不从 mode、用户
字符串或未受治理的 boolean 自行扩大 mutation scope。

旧进程内 `read-state` 不再是生产 freshness authority。freshness 来自 Runtime capability invocation 的
digest-only `filesystemObservation`，只有成功 terminal receipt 才会由 reducer 提升。restore 后仍由当前
RuntimeState 严格重建，不从 transcript、路径字符串或过期 checkpoint 补造。current-format codec 与
snapshot invariant 会严格重算 intent/ready digest；新 attempt 开始前清除旧 attempt 的 intent/ready。
带 observation 的成功 receipt 在 production restore、verification 与后续 edit freshness 消费前，还必须把
Artifact owner、result/evidence digest 与 observation exact 绑定；任一损坏或不匹配都 fail closed。
`filesystemObservation` 为 Pipeline 保留字段：MCP/adapter 不得通过 `CapabilityResult.structuredContent`
提供该字段，receipt 归一对此 fail closed。Runtime 仅从有匹配 filesystem intent 且 capability/effect/
receipt family 精确为内建 `read_file|write_file|edit_file` 的成功 receipt 提升或消费 observation；
其他 Capability 即使构造出合法 digest 形状也不能获得 read-before-edit authority。该 evidence 还必须保留
Workspace filesystem dispatcher 签发的进程内对象身份；签发 authority 使用不可序列化的 `WeakMap`
绑定 invocation、attempt、intent/operation digest、capability/effect、actor 与全部 target/content digest。
dispatch 还把 authority 固定到同一冻结的 `ToolExecutionResult` 对象；adapter 顶层伪造、复制或替换真实
result/observation、替换 recorded invocation/attempt 或跨进程恢复该对象都不能
通过 receipt normalizer。write/edit 的 terminal observation 还必须与同 attempt 的 durable mutation-ready
intent/operation 精确相符；read observation 不得携带 mutation-ready，且所有 observation 的 lexical target
必须与 durable intent 一致。

Local Provider 的所有文本观察共享同一 `decodeText` 核心（编码检测、二进制检测、换行正规化行为一致）：

| 入口                                | I/O            | 使用场景                                                              |
| ----------------------------------- | -------------- | --------------------------------------------------------------------- |
| `observe(read_file/search_content)` | Local Provider | 只在 observe grant 验证后读取完整 observation，或返回显式请求的行区间 |
| `prepareMutation`                   | Local Provider | 零写入捕获目标 identity 与完整 preimage                               |
| `commitMutation`                    | Local Provider | 重验 prepare identity/preimage 后使用同目录临时文件和 rename 原子发布 |

处理顺序（不可调换）：

```
Provider descriptor 读取字节 → 编码检测(BOM) → 解码+剥离BOM → 二进制检测(无BOM时) → normalizeEOL → 返回
```

Local Provider 的搜索遍历使用同一 no-symlink-follow 目录身份规则，不设置文件观察字节数或匹配总数的默认额度；
遍历目录、entry 与 content file 之间协作式让出 event loop，避免大型生产搜索独占 TUI/Runtime loop。
`.gitignore` 语义过滤后，`search_files` 结果稳定排序；`.git` 不再被文件 Provider 硬跳过，模型传入的 search glob 保留既有 brace
alternatives（例如 `*.{log,txt}`）。旧 async search 实现只保留为测试 oracle，生产 nonblocking 保证由
Local Provider 自身提供。ancestor 与 local `.gitignore` 都在 sealed boundary 判定后以 `O_NOFOLLOW` 打开，
绑定 regular-file identity，并分块解码、逐行解析完整内容，不以旧 1 MiB 大小限制拒绝有效规则；
symlink、identity 漂移或越界 canonical target 仍使搜索 fail closed。

文件 path evaluator 仍复用 `canonicalPathForComparison()` 解析最近存在祖先与 symlink identity，并保留
lexical Workspace identity，但其授权语义按 operation 分开：read path evaluator 对有效路径 allow，Policy 对
敏感 external direct read 与全部 external recursive search 追加模式感知授权；write 对 canonical
Workspace 内目标 allow、对外部目标返回 prompt；execute 对 Workspace 内目标同样 allow，只对 Workspace 外
identity 应用整体边界。因而当前受信任 Workspace 可位于任意宿主目录，且其中 `.git`、`.env`、`.ssh`、
`.agents` 等内容可由文件工具读写；宿主祖先名称不能降低 Workspace 信任。

Builtin frozen catalog 的 entry gate 与 Pipeline 仍会在异步审批后重新捕获 canonical target。外部 read 使用只读
`external_read`，其中敏感 direct target 或 external recursive search 先由 Policy 审批；外部 mutation 必须有
exact approved invocation 才能形成 `approved_external`。已批准 read/mutation 不会再因文件名或宿主祖先触发
protected-path 二次拒绝。Local Provider 不导入 Policy，只机械执行空的文件
path-name projection与 scope、canonical/no-follow identity、preimage/stale/ready/commit 约束。symlink/parent
swap若把 `workspace_only` 目标移到 Workspace 外会拒绝；若仍解析到 Workspace 内的另一路径，则按当前受信任
Workspace 语义继续执行并由 freshness/TOCTOU evidence 约束。按 [Agent Note 0131](../../.agents/notes/implemented/simplification/2026-08-24-whole-workspace-sandbox-admission.md)，Shell、MCP executable/cwd 与原生
sandbox 的 execute/process 投影也不得以内部名称缩小 canonical Workspace；typed Git 仍保留独立 schema、
repository hostile 检查与 capability routing，但不再依赖 Workspace `.git` 的原生名称级 deny。

### 搜索遍历的 `.gitignore` 过滤（Local Provider）

`search_files` / `search_content` 的工作区内遍历遵循 `.gitignore` 忽略规则（与 ripgrep 默认语义对齐）：

- **作用域为工作区根**：从工作区根到搜索根的祖先链上的 `.gitignore` 与遍历中每个子目录的 `.gitignore` 都生效；工作区之上的仓库级配置（`.git/info/exclude`、全局 excludesFile）不在范围内。
- **支持的规则子集**：空行/注释、`!` 反选、目录专用尾斜杠（`build/` 不忽略同名文件）、前导/中段 `/` 锚定、`*`、`?`、`[abc]`/`[!abc]`、`**`（前导 `**/`、尾随 `/**`、中段 `/**/`）、反斜杠转义；规则按目录叠加，后匹配覆盖先匹配。
- **被排除目录整体剪枝**：git 语义——父目录被排除后，其内部 `.gitignore` 不参与（无法用内部规则重新包含）。
- **`.git` 没有硬编码跳过**：只有匹配实际 `.gitignore` 规则时才剪枝，可显式搜索 Git metadata。
- **没有 protected-name 额外剪枝**：Agent/MCP 配置、credential-looking 文件和 additional execute deny root
  都属于受信任 Workspace 的可搜索内容。
- **显式单个文件目标不做忽略过滤**（显式路径优先）；工作区外搜索使用 `pathScope=external_read`，不加载 Workspace 的 ignore 规则。

### 编码检测与二进制检测的优先级

**编码检测在前，二进制检测在后**。UTF-16 文件 NUL byte 比例天然高（ASCII 字符每两字节一个 NUL），先做二进制检测会误杀。

**有 BOM 的文件跳过启发式二进制检测**。BOM 显式声明了文本编码，现实中不存在带 BOM 的二进制文件。

编码优先级：

| BOM        | 编码                                    | 剥离   |
| ---------- | --------------------------------------- | ------ |
| `FF FE`    | UTF-16LE                                | U+FEFF |
| `FE FF`    | UTF-16BE（byte swap 后以 utf16le 解码） | U+FEFF |
| `EF BB BF` | UTF-8                                   | U+FEFF |
| 无 BOM     | UTF-8                                   | 无     |

### 字节分类（Local Provider `decodeText`）

| 区间         | 判定       | 说明                                                                                                             |
| ------------ | ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `0x00-0x08`  | 非文本     | NUL 等控制字符                                                                                                   |
| `0x09` (TAB) | 文本       |                                                                                                                  |
| `0x0A` (LF)  | 文本       |                                                                                                                  |
| `0x0B` (VT)  | **非文本** | 垂直制表符，现代文件几乎不存在；遗留文件可由内部调用方传 `force: true`（该选项属内部接口，不暴露到模型工具表面） |
| `0x0C` (FF)  | **非文本** | 换页符，同上                                                                                                     |
| `0x0D` (CR)  | 文本       |                                                                                                                  |
| `0x0E-0x1F`  | 非文本     | 其余控制字符                                                                                                     |
| `0x20-0x7E`  | 文本       | 可打印 ASCII                                                                                                     |
| `0x7F` (DEL) | 非文本     |                                                                                                                  |
| `0x80-0xFD`  | 文本       | UTF-8 多字节（`0x80-0xBF` continuation + `0xC0-0xFD` leading）                                                   |
| `0xFE-0xFF`  | 非文本     | UTF-8 中无效字节                                                                                                 |

采样前 8KB，非文本字节超过 30% 则拒绝。

### 换行正规化（Local Provider）

读入后统一 `\r\n → \n`、`\r → \n`。`editFile` 的 `old_string` / `new_string` 同步做相同正规化，保证匹配一致性。

### edit_file 精确匹配（Local Provider）

`edit_file` 只按换行正规化后的 `old_string` 做精确匹配，不自动 trim 行尾或逐行空白。零命中返回
`old_string` 未找到；多命中且未设置 `replace_all=true` 时返回模糊匹配错误；显式
`replace_all=true` 才替换全部精确命中。宽松匹配不是 production fallback。

### 完整文件结果与 Shell 输出续读

`read_file` 省略 `limit` 时返回从 `offset` 起的全部剩余源行；显式 `limit` 只选择调用者请求的行区间。
文件结果不再受默认 2000 行、64 KiB 字符或单行前缀裁剪约束，`search_content`、`search_files` 和
mutation 结果也不再套用 Shell 的短预览投影。显式分页仍返回准确行号与下一行 offset，带尾随换行的文件
不得把终止空字符串计为额外源行。

Provider observation 的 `rawContent` 保留换行正规化后的完整文件文本，供 Pipeline 生成 digest-only
observation；这份 raw 副本不单独进入 RuntimeState 或 transcript。模型历史只接纳本次已经投影的工具结果，
`rawResultDigest` 对本次行号化结果取摘要，不能用已选行区间推断整文件 freshness。

正常 Shell 的完整 stdout/stderr 由 Managed Shell owner 持续写入私有磁盘 spool，内存中的 head+tail
capture 和 `shell_execute` 的 4000 字符投影仅作为终态预览。普通终态也返回准确 Shell 句柄，模型通过
`shell_read` 的 cursor 分页读完完整输出；每页保留完整 UTF-8 字符，并按实际 JSON 编码长度适配通信边界，
`moreOutput` 指示后续内容。只返回终态正文的 executor 按路补写，已收到流式输出的路不重复追加预览。
分页与预览不限制累计输出量，也不把省略的中间内容伪装为完整结果。写入失败必须使执行失败，不能发布
完整捕获承诺；临时 spool 与句柄由当前 Runtime 生命周期管理，宿主重启后不接管旧输出。

### rg exit code 1 ≠ error（`packages/builtin-runtime/src/catalog-contract.ts`、`packages/builtin-runtime/src/model/prompts/system-prompt-current.txt`）

`rg`（ripgrep）无匹配时 exit code 1，过渡 Shell adapter 判定 `ok: false`。子 agent 看到 failure 后反复重试造成恶性循环。在 Builtin shell_execute 合约和 prompt asset 中显式说明：rg exit code 1 = 无匹配，非错误，不重试。

### SubAgentErrorPayload 扩展（`events.ts`、`replay-blocks.ts`）

新增 optional 字段 `summary`、`toolCallCount`、`durationMs`，与 `SubAgentDonePayload` 对齐。`parseTaskResult` JSON 失败兜底添加 `error` 字段，消除 "Unknown error" 展示。

### Runtime context 路径格式（`packages/builtin-runtime/src/model/runtime-context.ts`、`apps/kite-service/src/bootstrap/runtime/subagent/tool-adapter.ts`）

`Workspace` 字段用 Windows 原生格式（`D:\work\my-project`）。仅在 `osPlatform === "win32"` 时追加一条 `shell_execute` 专用的 POSIX 转换提示，并明确说明 file 工具直接用 Windows 路径。

Subagent 在入口处将 `input.workspace` 经 `resolve()` 规范化；模型可见的 `Workspace`、`CWD` 与所有工具执行根目录共用该绝对路径，不读取启动进程的 `process.cwd()`。

### MSYS2 路径转换（`packages/builtin-runtime/src/sandbox/path-utils.ts`）

- `msys2ToWindowsPath(path)` — 单个路径精确转换，`/d/foo` → `D:\foo`；PS-01 后只用于明确的兼容/测试边界，生产 filesystem operation 使用 runtime context 指示的原生路径
- `normalizeMsys2PathsInText(text)` — 正则匹配全部 `/X/...` 模式并转换，用于 `shell.ts`
- `canonicalPathForComparison(path)` / `isPathInsideWorkspace(workspace, target)` — 对已存在的最近祖先调用 `realpath`，再拼回尚未创建的后缀；Approval Policy、file 边界与 search 遍历共同使用，确保 macOS `/var` 与 `/private/var`、符号链接 workspace 等文件系统别名不会被误判为外部路径，同时仍能识别通过符号链接逃逸工作区的目标。

上述两个 MSYS2 转换函数均以 `process.platform !== "win32"` 短路，Linux/macOS 完全透传。

## 跨平台行为

| 功能                        | Linux                                | macOS | Windows                                            |
| --------------------------- | ------------------------------------ | ----- | -------------------------------------------------- |
| `msys2ToWindowsPath`        | 透传                                 | 透传  | `/d/foo` → `D:\foo`                                |
| `normalizeMsys2PathsInText` | 透传                                 | 透传  | 正则替换全部 `/X/...`                              |
| `normalizeEOL`              | 无 CR，无操作                        | 同左  | CRLF → LF                                          |
| Provider 文本字节分类       | 字节级，平台无关                     | 同左  | 同左                                               |
| BOM 检测                    | `FF FE` / `FE FF` / `EF BB BF`       | 同左  | 同左                                               |
| Provider target identity    | lexical/resolved/canonical/no-follow | 同左  | 同左，operation 使用原生路径                       |
| Provider mutation publish   | pinned parent `openat`/`renameat`    | 同左  | 无 handle-relative backend，write/edit fail closed |
| runtime context Workspace   | 标准路径                             | 同左  | Windows 原生格式                                   |

### `pathScope` — 受控外部路径访问

每个 Provider operation 显式携带封闭的 `workspace_only | external_read | approved_external` path scope。
`external_read` 是默认免审的 observe-only scope；Pipeline 对 mutation 使用它会在 intent/Provider I/O 前
拒绝。`approved_external` 只来自已经分类、授权且 durable recorded 的 mutation invocation；Local Provider
只验证并执行 grant，不能从 `full_access`、命令字符串或旧 `allowExternal` boolean 自行扩大 mutation scope。

五个路径类 catalog entry 都是 schema/policy-only；唯一 Builtin executor 只通过 invocation-scoped filesystem
dispatcher 调用 Provider。策略层只为 external mutation 计算 approval；Provider 层再验证 canonical Workspace、target identity、scope 和 no-follow 边界。读取的
路径位置不形成 approval blocker；mutation 的任一治理层缺失仍 fail closed。sealed production process
capability surface 不得把文件工具读取误分类为原生进程 external-path capability。

## 验证

```bash
bun run typecheck
bun test tests/isolated/exclusive/tools.test.ts
bun test apps/kite-service/test/tool-definitions.test.ts apps/kite-service/test/tool-policy.test.ts apps/kite-service/test/isolated/runtime/agent.integration.test.ts apps/kite-service/test/subagent-runner.test.ts tests/integration/builtin-runtime/context.test.ts
```

## 关联文档

- [Shell 平台兼容性](shell-platform-compatibility.md) — bash 选择策略、MSYS2 DLL 依赖
- [工具描述契约](tool-description-contracts.md) — 工具 ACI 契约
- [Runtime 架构](six-concept-runtime-architecture.md) — workspace 与 authority 边界
- [TUI 渲染规范](../../apps/kite-cli/docs/terminal-output.md) — Static、引用稳定与终端渲染
