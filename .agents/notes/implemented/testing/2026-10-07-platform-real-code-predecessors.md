# Agent Note: 按依赖输入和平台固定真实代码前驱

Status: implemented

## Problem

真实升级与冷回退必须让两个原始源码各用自己的 builder 生成可启动候选，并通过已安装入口继续原数据。早期固定 macOS 前驱的原 SQLite 来源集合只有3.51.3/3.53.4；Linux Bun1.4.2实测 builtin3.53.2，原 builder 在任何业务派发前准确拒绝。复用 PC 展示层后 bun.lock 已变化，原 macOS 3140／Linux 1b796 输入不再满足相同依赖守卫，Mac 原作业实际在 bun.lock 被拒绝；旧资格不能沿用到变化后的输入。改写旧来源检查会使“原始前驱”失真；只改版本文字又无法证明实际代码兼容。2026-10-10原完整版本作业又在Agent清单被准确拒绝：`e587a2a9`仅加入process-observation export／build source-entry，依赖与锁文件没有变化。2026-10-11完整默认实际又在Service清单被拒绝：`21eb43d8`只新增windows-native-bootstrap export／build source-entry，其他字节与原前驱相同。这些准确来源入口增量需与任意清单差异区分，不能宣称全部11项当前仍raw byteequal。

当前要求和完整合同归[Terminal owner](../../../../apps/cli/docs/terminal-release.md#验证边界)、[Native owner](../../../../apps/desktop/docs/native-release.md#linux-真代码升级与冷回退)与[发行约束](../../../../docs/active/release-control.md)。本决定只管理本地比较输入，不改变产品的宿主Shell、安装、信任或回退行为。

2026-10-11完整默认又在根清单被准确拒绝：已提交 `b16412a0` 只扩展 `test:runtime:stdio` 的正式CI覆盖，原六文件保留、追加平台stdio文件及独立进程的packaged-default文件，其他字节、依赖、锁与补丁不变。这也使Windows纯输入的历史SHA断言误把当前根清单当作原前驱；固定历史SHA需核实际Git原字节，当前输入另核准确映射，不能只改expected SHA或泛化忽略scripts。

## Decision

2026-10-16后续范围校准：用户确认保留0002事务审计，当前兼容链另固定同时支持该schema且11项输入raw identical的4a4c真实提交，原a2b／837改保legacy准入与安全拒绝。此处固定原源码／原builder／完整依赖与身份的理由继续适用；不再把下文旧组合的历史通过当作当前0002可冷回退证明，完整新决定见[闭合schema前驱](2026-10-16-schema-compatible-predecessors.md)。

2026-10-16 输入补充：已提交 `cf6b4946e` 的 Agent context-estimate export／build／gpt-tokenizer 三件套及 UI ink-scroll-list workspace 声明、`21fd426d7` 的 UI Markdown export 未进入原 matcher，导致现行输入在 lock／清单阶段拒绝。新增[精确声明投影](../../../../tests/fixtures/unified-agent/predecessor-workspace-declarations.ts)只按唯一锚点撤销完整已知组合，再交原 matcher 全字节比较；resolved packages 不改，原 frozen commit、历史 SHA literals、基线 SQL、其余拒绝断言保持。原 match 标签描述历史基线投影，provenance 另记当前原字节 SHA、具体 refinement／commit 与投影 SHA，不把投影摘要当当前摘要。完整当前文件也独立锁 SHA；新增反例核缺项、重复、版本、错位置、额外字段与闭包变更。

同轮两类依赖镜像明确排除 [development renderer](../../../../apps/desktop/scripts/development-renderer.ts) 所属的准确 `apps/desktop/node_modules/.vite-desktop-dev` 真实目录。该开发缓存可含生成的 `package.json`，不属于已安装依赖，也不应带入旧源码构建；不清理用户缓存、不按通用隐藏目录放行。同名符号链接保原 escape／missing 校验，其他非链接 package 目录仍拒绝，原依赖字节、源码身份与旧 builder 闭包检查不变。

当前 POSIX 十一项中六项原字节相同、五项按准确映射比较；Windows 七项原字节相同、四项映射。Windows Agent 仍仅走自身 parser matcher，只有原允许的 lock／root／UI 路径可进入 Terminal matcher，不借 POSIX process-observation 或 Service source-entry 许可。下文八项／十项 raw byteequal 属于此前输入范围；现行字段与完整准入归 owner，不沿用旧数字声明当前全部原字节相同。

[物化夹具](../../../../tests/fixtures/unified-agent/terminal-predecessor.ts)当前固定复用原 PC 展示层后的 DB7 原提交 a2b6441fde28d9c0f895a26e6a9d2471d2b1b242，不开放调用者任意选择前驱。macOS 的3140fe6d37131050033c66ffd9637fe7cd967da9与Linux首次接受准确3.53.2的1b796e30ab0f3638767095d86d4afd374eae662a仍保历史输入和拒绝理由。此前输入核11项锁输入中的8项完整字节相同；Agent清单只允许 `e587a2a9` 相对原前驱的准确 process-observation export／build source-entry 增量，Service清单只允许 `21eb43d8` 的准确 windows-native-bootstrap export／build source-entry 增量。根清单只接受 `b16412a0` 的准确 stdio CI 完整脚本行增量，用原唯一行构造预期；两个source-entry path分支各用两个唯一anchor，所有分支从原bytes生成完整expected并与当前整份bytes比较，任何其他依赖／脚本／metadata／格式差异仍拒绝，保存原SHA与currentSHA及独立match。此前10项同字节加Agent例外只属当时输入；不追认后来的Service变化为同字节。原 resolved package 闭包、其余workspace清单、补丁、Core format1 SQL与所有原始来源守卫保持，不修改旧源码或其清单；依赖镜像保准确已安装字节与原workspace源码，旧builder仍核闭包。原源码构建前后必须干净；旧Terminal/Native都在删除旧源码前完成，成功后搬迁并删除全部原输出。准确commit/platform/来源/候选/hash随实际结果登记。

Terminal与Native都要求包内Agent代码字节实际变化、候选身份不同和完整已安装A→B→A→B数据链。macOS的两个原Main/renderer差异断言保留。历史Linux 1b796组合的生产变化为Agent worker原生写锁等待；当时Main制品hash不同、renderer相同，只记录实际关系，不造假前端变化。当前a2b6441f的Linux组合尚未执行，依用户顺序在重构完成后由GitHub Actions验证；历史结果不为它授予资格。

Native使用候选manifest中的实际Electron入口、明确Node ESM、平台ps argv与准确父PID；四次窗口显式开启并检查Chromium sandbox。原360/420秒整例、30秒命令、120秒Native driver及15秒窗口上界保留。release candidate明确调用三项整文件命令：POSIX Terminal、macOS Native、Linux Xvfb Native；Required unit仍完整发现并有显示环境。guard拒绝关闭、错平台、echo、过滤和缺显示。

Windows新增源码接线固定独立837a2b8c前驱，其当时11项锁输入中10项原字节相同，根清单只接受与POSIX共享的已知 stdio CI 脚本准确增量，保存双方SHA；已具Windows两类builder／DB9；不套用本Note的POSIX清单两处例外或DB7拒旧结论。原源码build port与自身builder生成两类输入，Windows安装／版本切换／维护完整调用者与平台未验范围归[现行提案](../../proposed/testing/2026-10-10-windows-native-installed-caller.md)和[Terminal owner](../../../../apps/cli/docs/terminal-release.md#windows-真实代码升级与冷回退调用者)。本Note原POSIX决定／历史证据继续适用，Windows原生资格尚未取得，不能沿用历史Mac/Linux运行证据。

共享[纯stdio输入matcher](../../../../tests/fixtures/unified-agent/predecessor-stdio-input.ts)只识别同字节或根清单唯一原完整脚本行的确定增量，然后全字节比较。Windows不复用POSIX两个source-entry例外。原历史SHA表、固定commit、十一项路径、原identical/changed-byte/平台断言保留；原字节从Git只读取得，新增完整当前十一项映射、原/当前SHA和未解释差异拒绝。两纯输入整文件8pass/124assert；macOS原Terminal360秒整例actual0/336断言/134.010秒、全输入与Git不变。准确本轮证据归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-独立能力与并行工具完整行为)，不授Windows原生或发布资格。

## Alternatives considered

- 在Linux照搬3140前驱与当前官方Bun：原完整测试实际在sqlite_release_identity_invalid失败，不能启动兼容链。保留失败并选择原始、已准入Linux来源的固定前驱。
- 改旧SQLite白名单、预加载另一引擎或替换旧builder：会违反原源码与来源身份，未采用。
- 只换旧官方Bun以保3140来源集合：明确试验的官方Bun1.3.12内置3.51.2，也不在旧集合；没有持续版本猜测或修改根运行时/依赖。保当前1.4.2和准确已准入原源码。
- 只改productVersion或给当前Native配旧inner：只能证明指针或混合闭包，不能证明两份原始代码；保原两层builder与实际Agent差异。
- 为沿用历史提交而忽略新的锁文件，或给旧源码注入当前页面：会使两个候选混入不同依赖或改写历史输入。选择真正已提交、锁依赖相同的PC展示层后DB7源码，当前只识别上述准确来源入口增量，其余守卫保持。
- 泛化忽略exports／scripts、只比dependencies字段或给旧源码补当前入口：会接纳未审查构建变化或改写原始输入；仅接受对应path已知export/build原字节转换，变更依赖／额外export／build target／metadata／错path／缺任一增量的实际unit均拒绝。
- 删除Mac前端差异断言或给Linux造假renderer变化：缩减既有Mac资格或虚构演进；仅新增Linux范围，记录实际字节关系。
- 把Docker验证容器接入默认Shell：用户明确保留macOS宿主工具链和广泛只读宿主视图，容器仅作独立验证。

## Consequences

历史Linux arm64 1b796组合的完整Terminal文件actual0/336条Bun断言/60.741秒，完整Native文件actual0/374条Bun断言及窗口断言/171.298秒，四次普通退出结束于driver80.070秒。原Store/Command/Run/Model/caller、352041字节B全文/hash/ref、冷GET游标/Provider及回退后的新上下文保持；双层lease与Core/Native数据库inode/bytes/config、最终卸载保数据均核实。失败输入、原日志与修正归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-真实代码升级与冷回退)。

此前DB8冻结范围的macOS a2b6441f组合完整Terminal文件actual0／1pass／336断言／249.85秒，完整Native文件actual0／1pass／513条Bun及driver断言／320.79秒。第四B窗口原侧栏惰性产生DB8 unknown申请，原四窗口于94.968秒内完成；随后同一已安装候选再完成两个独立冷窗口。旧DB7 Native明确拒绝私有操作且保原bytes／inode，兼容Core三条历史仍完整GET；切回当前版才明确原GET查回，Provider仍3，六Service普通退出、双EX及最终卸载保数据。私有原字节在明确查询前保持，查询只保存原申请结果；不自动恢复数据。原420／120／15秒定义保持，新冷段独立60秒；两段最终只卸载一次。原锁输入、页面标记、重复安装导致整例超时及跨桥Error属性的真实失败均保留，准确范围归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08native-db8-真实代码回退)。

2026-10-10当前macOS组合沿原四窗口和两cold窗口补实际DB9拒绝／原Command完整查询、installed v18 backup／inspect，并沿原目录缺失点补明确rollback的Native消费者与保留complete腿。新增观察先从Native状态等准确Job终态，稳定Core probe仍保原读取期间字节不变断言；inspect选择实际backup返回目录。该Job公开Execution按正式schema的全部实际16字段与独立原Core记录比较，完整result、冷Core原记录和finding全对象比较均保留。四次真实失败、最终完整作业和准确输入归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10db9-版本切换与安装版维护恢复)；仍只证明本地两个原代码候选及限定维护消费者，当前a2b6441f Linux组合尚未执行。

2026-10-11Service来源入口修复后的两个原macOS完整文件再次实际运行：Terminal1pass／336断言／118.88秒，Native1pass／643Bun断言／221.20秒及原driver断言。各4386tracked regular输入与Git状态全程不变；准确9+2分类、原代码／候选身份、三任务冷链、DB9私有拒绝／原结果查回、installed backup／inspect、普通退出／EX及卸载保数据均按各自原范围登记于[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)。该Service例外本身不授予DB兼容能力，仍由原完整Native链证明。

本地比较使用HEAD加当前dirty实现，不是clean发布或已发布predecessor/T029；manifest/archive SHA仅证明完整性。Docker VM原生arm64结果不替代GitHub-hosted Ubuntu x64、Windows、四Auth/Vault、默认宿主Shell、正式持续负载或完整§35/T/E。此前只读Agent被线程上限拒绝的片段未取得整片独立审查，root自检不替代它；本轮边界只读审查已完成，仍不替代§35独立迁移审查。37能力保持partial、wholeV13=false，完整默认回归及正常Git门禁在实际交付范围另行登记。

本决定补充[Native闭包取舍](../architecture/2026-10-04-native-complete-closure-and-cli-registration.md)，不替代其两层使用权、原nonce CAS及数据保留理由；原始源码、引擎准入、依赖和macOS前端差异断言仍适用；旧固定提交仅保其历史范围。
