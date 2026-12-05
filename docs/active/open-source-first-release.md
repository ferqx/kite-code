# 单维护者开源首发规则

状态：active

读取时机：修改发布脚本、安装器、候选版本 workflow、生产路线图、Task 状态或首发能力边界时。

验证：`bun run check:runtime-packages`、`bun test tests/integration/scripts/unified-ci.test.ts tests/isolated/unified-agent/release-tools.test.ts`、`bun run release:build`、`bun run release:verify`、`bun run release:smoke`、`bun run check:docs`；平台结论按[当前进度](../plans/unified-agent-refactor-v1-progress.md)。

相关：[Agent Note 0068](../../.agents/notes/implemented/process/2026-08-04-single-maintainer-open-source-first-release.md)、[Agent Note 0069](../../.agents/notes/implemented/process/2026-08-04-first-release-terminal-scope.md)、[Agent Note 0093](../../.agents/notes/implemented/process/2026-08-09-opencode-go-release-provider-smoke.md)、`release/oss-first-release/task-status.json`、`.github/workflows/release-candidate.yml`。

当前发行入口和资格以[本轮发行范围](release-control.md#本轮发行范围)、[V1.3](../plans/unified-agent-refactor-v1.md)及实际进度为准。下文旧 State/App Server/standalone 格式与 `release/oss-first-release/` 记录仅保留历史，不能用于新候选构建或放行；仍适用的安全/三平台/发布者认证约束没有撤销。面向使用者的 README 不重复发布门禁。

2026-10-26 已按用户要求删除除 `apps/kite-cli` 外的旧架构模块。当前实现由[现行 workspace 边界](unified-agent-boundary.md)及各现行 owner 定义；本文指向删除前固定 revision 的源码、旧模块机制和旧测试仅供历史追溯，不再是可运行入口。仍适用的授权、未知结果、恢复、数据保护与发布资格约束继续生效，删除源码不表示这些门禁已经通过。

## 保留的安全与平台约束

`G0` 只判断本地正确性和安全：规范测试通过；Workspace 越界、secret、network、MCP write、
destructive/unknown effect 与 Verification false pass 继续 fail closed；P0/P1 为零；安装、卸载与回滚
smoke 通过。

日常 PR 的 Required workflow 是首发候选前的合并门禁。其中真实 TUI PTY suite 仅在单个 runner 内串行；
CI 将默认 scenario 清单稳定分到四个相互独立的 runner，并由同名 `tui-system` 汇总 gate 在所有分片成功后
才报告成功。这不会将 PTY 并发或单个分片通过误作完整 G0 证据。

当前版本不包含 evaluation、record/replay baseline 或真实 Provider smoke job。后续重新建立 evaluation 时必须
以新的计划、数据边界和独立门禁重新准入，不能恢复已删除脚本或把产品 replay/restore 语义当作评测框架。

Required workflow 的 `push` 精确覆盖 `main`、`compact`、`man` 与 `el-refactor`，`pull_request` 不限定分支。
并发取消仅作用于同一 PR 或 ref 的过期运行；已打开 PR 的上述分支推送仍可分别触发 push 与 PR 检查，二者不互相取消。
其中 `man` 的单父直接推送会失败，只接受通过 Pull Request 产生的合并提交；该守卫不扩展到 `el-refactor`。
本地 pre-commit 守卫提供更早的反馈，远端分支保护仍是最终写入控制面；workflow 触发范围不修改远端分支保护。

`G1` 判断普通发布可用性。GitHub-hosted macOS、Ubuntu、Windows 各自核验 Electron Node 候选的原生构建、安装、启动和退出。release notes 记录所发候选和实际限制。TUI／CLI smoke 适用于含相应入口的候选，公开分发范围由本轮发行边界确定。 [本轮发行范围](release-control.md#本轮发行范围)

适用测试失败或缺失三平台 run 时，结果保持未验证或 blocked。

以下拓扑与数据格式属于历史候选。项目采用未发布clean cutover。默认terminal fresh profile直接创建exact `kite-session.sqlite`；正式CLI/candidate不导入旧
`kite.sqlite`，不提供Store 7/8 migration或启动期source cleanup。旧Store原样保留但不是fallback。

首发terminal拓扑已切到parent-owned App Server：每个本地TUI或foreground CLI通过stdio连接同build
Host/Builtin/History/App Control composition，多个进程只通过durable Store共享Session facts。普通启动没有HTTP/Web listener；显式
`kite server start/status/stop`提供fixed exact protocol本机daemon且不参与默认发现；旧Service/Web控制面已经删除。
App Server internal stdio、development loopback WebSocket、
browser与Desktop reference不等同于remote/public Web access。
KLSV1-06 的本机源码与 dirty-source candidate smoke 只证明当时的单平台开发状态。后续 KASD implementation head
`af7c7596c2e1b7b4aa6eccb12375aca017b45222` 已由
[三平台候选 run 33659494358](https://github.com/ferqx/kite-code/actions/runs/33659494358)完成 macOS、Ubuntu、Windows 的
build/verify/install/process/PTY/smoke 资格；证据边界见[完成记录](../../release/app-server/evidence/2026-09-03-app-server-session-decoupling.md)。
该批次不自动覆盖后续生命周期升级、Store 兼容性或桌面包的新增验收；这些变更按各自计划和证据判断。

## 制品与安装

原生 compiler 的 jsdom 适配与被动 Web HTML 提取边界由 [Builtin owner](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/builtin-runtime/docs/extensions-and-verification.md#web)维护。[原生网页回归](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/tests/release/web-extraction-compiled.test.ts)使用正式 compiler 生成独立可执行文件并实际运行，不能只以源码模式通过证明安装产物可解析网页。本次验证环境为 macOS arm64、Bun 1.4.2，不替代其他平台资格。

macOS 原生编译完成后，构建 owner 对可执行文件重新执行本地 ad-hoc 签名并严格校验，再读取字节生成候选摘要，避免编译载荷使嵌入签名失效而被系统直接终止。该签名仅满足本机执行校验，不提供开发者身份、notarization 或发布来源证明。

`bun run release:build`为当前平台编译`kite` CLI、`kite-tui`与`kite-service`，并生成`payload/web`静态资产；其中固定
`api-docs/openapi.json`逐字节来自canonical Agent API OpenAPI，
是verifier、installer preflight与smoke共同要求且由manifest checksum绑定的必需asset。所有制品共享 candidate identity，另生成 gzip tar、严格 manifest、
逐文件 SHA-256 和 archive SHA-256。checksum 是完整性信息，不是签名、notarization、provenance 或
attestation。构建只允许当前 OS/architecture 的 native target；macOS、Linux、Windows 各自由对应
GitHub-hosted runner 生成，不通过 cross-compile 或候选构建期 runtime 下载替代真实平台验证。PR workflow
显式 checkout `pull_request.head.repo.full_name` 的 `pull_request.head.sha`，并要求 manifest `commitSha` 与
该 SHA 完全一致；不得把临时 merge ref 登记为最终候选提交。fork PR 只以只读权限构建其自身 head repository。
全部workflow第三方Action固定到经过核对的40位commit；当前checkout与artifact上传使用Node 24主版本，setup-bun固定到Node 24 runtime的v2.2.0 commit，
禁止重新引入浮动major tag或已触发runner弃用警告的旧Action runtime。
归档 writer 会规范化 tar entry 时间戳并重算 header checksum；相同 target、manifest 和文件内容
必须生成字节一致的 `.tar.gz`，不能让构建墙钟改变候选 SHA-256。
Standalone build resolver机械覆盖十六个workspace package的全部public export，包括browser-safe `agent-api-contract`与
`agent-api-client`；resolver直接指向repository source，不能经`node_modules/@kite-ai/*` workspace symlink解析。

`bun run release:verify` 在执行 payload 前检查 archive 文件集合、manifest schema、目标平台和全部
checksum；CI额外传入`--require-clean-source`，拒绝上传从dirty worktree生成的候选。`bun run release:smoke`在
临时prefix中完成安装、CLI help/version、已安装standalone TUI通过parent-owned App Server的真实PTY startup、显式daemon start/status/stop、
installed Service MCP stdio wrapper、retired companion absence、旧/新immutable candidate TUI同profile并存、第二候选安装、回滚和卸载。候选先写入并验证`releases/<candidateId>.next`，再原子
改名到 immutable 最终目录。v2 managed-install marker 与唯一 `active` pointer 原子绑定当前/previous candidate；
stable launcher 将启动时的 candidate root pin 给 child process，running process 不重新读取 pointer。首次安装才以
atomic copy创建`bin/kite`、`bin/kite-tui`与`bin/kite-service` stable launcher；upgrade/rollback只验证既有
launcher identity，不逐文件替换或停止仍在运行的旧 candidate。POSIX uninstall 只删除已核验的发行内容，保留安装根、固定选版锁及已有 Store 维护协议标记，以便重装继续遵守候选资格；Windows 尚无该选版锁，沿用完整移除。卸载不发送进程控制命令。upgrade/rollback 不更换运行中的服务；显式 daemon 切换由 `kite server restart` 发起，忙碌时需等待或明确 `--cancel`。进程身份不确定时拒绝控制，不自动强杀。upgrade还拒绝跨 OS/architecture target替换。安装器只修改带自身marker的显式prefix；目标为根目录、用户home、
符号链接或不匹配 marker时拒绝覆盖、回滚或删除。

当前候选manifest的`releaseSlots`绑定CLI、TUI、Service与Web entrypoint/identity；Coordinator、Worker、Gateway slot必须为null且archive
不得包含对应executable/launcher。这些asset identities不等于三平台process/runtime qualification。Windows resolver只接受v2 marker、唯一`active` regular-file
pointer、immutable candidate 与 exact identity，并对 runner/marker/pointer/runtime 执行 no-follow 校验。POSIX rename
后会 flush 父目录；Windows launcher、active pointer与marker统一通过locked-directory ordinary atomic publish落盘。partial publish会因
marker/pointer/checksum不一致fail closed；installer不把hosted虚拟磁盘高延迟的write-through或`FlushFileBuffers`作为安装正确性前提，
也不依赖Bun `fsync`；其locked-directory publication、ACL 与
三平台安装/运行 qualification 仍须 hosted/真实证据，
不能以本地结果代替。

首发预构建架构为 macOS arm64、Linux x64 与 Windows x64；其他架构可以从源码运行 Bun，但没有首发
预构建候选包。候选 workflow 不签名、不发布 Release、不上传 secret。它在三个 GitHub-hosted runner 上构建并运行
同一 smoke；Windows runner还会在构建前执行Service state current-user ACL/non-reparse owner test及ACL drift负向断言，
该process-global/child-process owner suite固定置于`packages/kite-local-runtime/test/isolated/`并由workflow串行运行，
随后上传候选 artifact 供维护者检查。正式公开 Release 与 npm publish 不属于该 workflow。

## 能力边界

- Manual Compaction、本地 Verification、MCP write 与 Skills 的 conformance/security Gate 保留。
- capability profile 只能收紧 embedded ceiling；项目配置和模型输出不能扩大它。
- MCP write、effectful Skills、remote telemetry 和其他高风险能力默认关闭，需要本机用户显式开启并
  继续通过运行时 admission。
- Auto Compaction 首版不受支持并默认关闭；未来若要启用必须重新立项。
- remote/LAN Web、多租户、托管 runner、服务端 credential custody、无人值守共享 writer 和远程发布控制面明确不受首版支持；
  private loopback Web REST client只复用显式daemon的Runtime/Store composition，并仍需hosted qualification闭合后宣称三平台支持。

## 明确移出路线图

项目不规划第三方评审 Gate、Sigstore/OIDC、SLSA/provenance、平台发布者签名、企业 SBOM
attestation、external cohort、长期服务等级/error-budget、dogfood/canary/maturity promotion、独立
Release/Security 人员或 production evaluator authority。旧 fail-closed contract 可以保留为历史安全
资产，但不再形成 Task、milestone、产品能力或未来承诺，也不得出现在 G0/G1 的通过声明中。

## 状态权威

[Task 状态源](../../release/oss-first-release/task-status.json)是完成/取代数量与发布状态的权威，当前终态为 83 `completed`、25 `superseded`、0 optional。路线收敛原因见 [Agent Note 0069](../../.agents/notes/implemented/process/2026-08-04-first-release-terminal-scope.md)。各旧 Phase 计划只保留任务说明与历史证据，其 execution binding 与 milestone 不决定当前发布状态。

## 新通用终端候选的独立资格

V1.3 继续用 Bun 构建、校验和测试候选。新安装的独立 Terminal 与 Native 使用候选内 Electron Node 运行 Service 和受支持的安装版命令。macOS arm64 已有源码树外的实际执行、安装、回退、退出和保数据卸载证据。新版 Linux／Windows 的原生资格、生产 sandbox/exporter 和正式分发仍按当前发布门禁分别核验。清单及归档摘要提供完整性校验，签名与发布者认证依所发平台和制品核验。 [终端制品 owner](../../apps/cli/docs/terminal-release.md) · [平台与完成约束](release-control.md#平台与完成约束)
