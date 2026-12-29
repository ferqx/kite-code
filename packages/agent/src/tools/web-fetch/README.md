# 普通 Web Fetch 工具

模型工具名保持 `web_fetch`，可信 model 元信息启用声明属性的 snake_case 投影。`max_chars` 省略时返回完整提取正文，`timeout_ms` 省略时为60000毫秒；内部工具身份与逐跳网络准入保持不变。默认 Auto 识别到敏感材料时在整批发出前独立审核。获准后按各页初始来源约束页面与 robots 重定向，来源变化时在再次联网前停止。见[实际网络测试](../../../../../apps/service/test/isolated/web-permissions.test.ts)。

成功结果的 `details.executionId` 取实际 ToolContext；纯模型呈现将其作为独立宿主回执的 `execution_id`，与明确标为不可信数据的页面正文分开。网页文本、URL 或页面 token 不能声明执行身份。原 `content`、完整 Artifact 正文、截断与网络元数据保持；该呈现不产生新授权或额外读取、模型请求。[Core 回归](../../../test/isolated/web-fetch/core.test.ts)核页面含伪造 ID 时下一模型仍取得准确宿主回执，原正文保持。

非成功 HTTP 响应保留准确状态码及固定可读说明，区分未找到、认证／访问限制、限流和远端服务失败；不复制错误响应正文或 headers。初始 URL 格式错误与被禁止的地址分别保留 `web_url_invalid`／`web_url_denied`，说明纠正语法或尊重边界，不把参数错误误当权限拒绝。失败不代表已取得页面内容，也不自动重试。[核心回归](../../../test/isolated/web-fetch/core.test.ts)经真实 Runtime 核准确状态进入下一 Model，以及非法／禁止 URL 的零网络事实。

宿主可复用 `isFakeIpAnswer` 和 `resolveDefaultWebDns` 识别整组虚拟地址并按 `defaultWebDns` 查询。返回的是候选地址，调用方仍须检查全部地址并固定连接目标。

`@kite-ai/agent/web-fetch` 导出 `createWebFetchExtension`、`createWebFetchBindingFactory`、`createPinnedWebNetworkPort`、`createPassiveWebExtractor` 及中立的宿主 port。导入和注册均不会解析 DNS、启动 Worker 或打开 socket。`builtin.web@1` 只注册 `web_fetch@1`；Core 必须授权并派发这个普通 Tool。远端内容和宿主资源准入都不能赋予 Tool 权限。

单页输入是封闭的 `{url, max_chars?, timeout_ms?}`，默认返回完整正文。只有显式传入正整数 `max_chars` 才选择正文前缀，并通过 `details.truncated` 记录这一选择。没有 8K/16K 文本上限，也没有合法跳转次数上限；规范化 URL 构成的真实循环会失败，每个实际跳转都重新准入。URL user-info 和 metadata 名称被拒绝。响应解析的安全边界为实际解码后 5,000,000 字节，支持的 gzip/deflate/br 解压后也受此边界约束；这是单次响应的解析边界，不是累计 Run/Artifact 预算。默认 60 秒总时限从获准派发后的 Tool 入口开始，不包括审批等待，覆盖 parser asset 校验、robots、域名队列、传输和解析；显式正整数 `timeout_ms` 可覆盖默认值，较长的显式超时使用分段计时器。工厂以 `defaultTimeoutMs` 暴露同一运行默认值供 Service 封存，模型 schema 描述使用同一常量。robots 独立 3 秒宽松回退保持。取消仍立即传递至本请求的 socket/Worker，不等待总时限到期；不据此宣称远端服务器的工作已停止。

多页输入为 `{urls, max_chars?, timeout_ms?}`，`url` 与 `urls` 必须恰选一项。`urls` 按输入顺序接受 1–5 项。每项独立执行，包括重复地址。一次审批覆盖完整列表与限制。每页独立取得请求 scope、检查初始 robots、执行逐跳准入，并在连接前按原 Tool Execution 与输入下标记录审计。最多并行两页，同源沿用 500ms 队列；整批时限最多 60 秒，含排队、读取与解析。取消停止排队项并等待在途清理，清理无法确认时原执行保留 `outcome_unknown`。

批量回执按下标给出成功、HTTP 状态或具体失败码。至少一项成功时保留其他项的失败，全部失败时工具失败。`max_chars` 对每项选取正文；批量模型消息最多 32 KiB（计入 UTF‑8、JSON 转义及宿主回执）。超出预览的已选正文按页保存在原 Execution 作用域的 Artifact，`previewTruncated` 标注预览裁剪。网页内容放在独立的不可信数据区。Service 在新 Run 的 `snapshot.web.batch` 封存上述边界；仅有旧单页绑定的 Run 冷恢复及其子 Run 继续使用旧定义。[Runtime 回归](../../../test/isolated/web-fetch/core.test.ts) · [审批回归](../../../../../apps/service/test/isolated/web-permissions.test.ts)

可复用授权只根据原料中每个初始 URL 的规范化 `URL.origin` 提供，同源才展示范围；固定协议、主机、端口与当前宿主策略。同一 Session 以后命中的原授权，经 Store 最终派发事务后由 Core 向 Tool 提供实际采用的范围。无持久范围使用的有效批准显式为 `null`，正式 Service 缺少该事实时在发起网络前失败。受该范围约束的页面和 robots 各跳在进入原网络 port 前核对来源；不符不触发对目标的准入、DNS、审计或连接，也不转换为普通 robots 回退。范围内 robots 缓存与普通一次性／完全访问分开；网络策略、DNS、公网限制和审计照旧。[Service 本机隔离回归](../../../../../apps/service/test/isolated/default-web-fetch.test.ts)核原范围批准、复用、单次及批量与两类跳转，不依赖真实外站。

可信宿主提供 `PinnedWebNetworkOptions`，其中包含封存的 `off`、`public` 或精确主机 `allowlist` 策略，以及 `admitHop(binding,{signal})`。binding 携带原始 URL、当前跳转/资源及实际 execution、Session、原 Store 身份；资源准入独立于普通 Core 授权。所有 DNS 候选地址都要检查，允许地址与私有地址混合的响应在连接前失败。自有直连在 Node HTTP(S) lookup 中固定已验证地址，同时保留原 Host、TLS servername 和证书校验。不使用全局 fetch、ambient proxy/cookies/credentials 或自动跳转。

`proxy` 是宿主已选定的 HTTP/HTTPS 入口与 `noProxy` 绕过表；低层 port 自身不读取环境或发现系统设置。HTTP/HTTPS 目标均通过 CONNECT 连接已验证的字面 IP，代理不能重新解析目标域名；原 Host、TLS SNI、证书链与主机名检查保留，HTTPS 代理本身也校验证书。仅支持无需认证的 HTTP/HTTPS 代理，拒绝 user-info、路径、查询与片段；不转发 Proxy-Authorization，不跟随 CONNECT 重定向，不在代理失败后直连。每次连接有独立 agent，关闭 ambient proxy；握手、响应体和取消均归原请求，不取消兄弟请求。可信 `certificateAuthority` 可提供所属 CA，证书/名称校验始终开启；该选项不接受 JSONC、模型或网页输入。

`recoverFakeIp` 默认关闭，正式默认 Service 显式开启。仅非字面主机且系统 DNS 的 1–64 项有效候选全部属于 `198.18.0.0/15` 或 `2001:2::/48` 时，使用固定 Cloudflare HTTPS DNS wire POST（`cloudflare-dns.com/dns-query`，公网 bootstrap IP）恢复真实地址。另有默认 Service 选择的 `recoverProxiedTeredoDns`，只在有效系统候选含 `2001::/32` 且其余地址均为公网，以及当前目标与默认 DNS 服务经代理选择后命中同一个入口时触发复核。该分支保留两者的 `NO_PROXY` 和分协议出口选择；其他非公网候选、字面地址与系统解析失败均不触发复核。

可信 `dnsOverHttps` 可选择另一 HTTPS endpoint 和 1–8 个公网 bootstrap IP，显式选择时跳过系统 DNS。当前连接固定使用第一个 bootstrap 地址，不重新解析 endpoint；标准 wire A/AAAA 顺序查询并检查 transaction ID、问题名/类型、边界、压缩及 CNAME 环，65,535 字节上限，不跟随 DNS HTTP 跳转。解析请求只发送目标域名。自动复核替换整组系统候选；所有 HTTPS DNS 结果继续执行原全候选公网检查，然后才记录目标审计并连接。失败和取消不改用未验证的系统结果。

URL 中的字面地址同样接受检查；private、loopback、link-local、metadata、reserved 及非 global 地址被拒绝，IPv4-mapped 与 transition IPv6 也被保守拒绝。显式宿主选项 `allowLoopbackForTests` 只用于本机 fixture 资格，不能推导生产网络授权。宿主可注入 DNS 解析，但仍不能绕过地址校验。单跳 `WebNetworkPort` 是明确的可信契约，其实现必须在 socket I/O 前运行 `beforeConnect`；提供的 pinned port 会在准入/DNS 后执行它，并等待普通 extension record 写入。记录包含精确 URL SHA-256、host/port、策略 revision 和已验证地址；query string、fragment、原始 URL 和响应正文不是 audit/log 字段。原 Tool 输入仍由 Core 作为准确原始意图保存。

排查 `web_destination_denied` 时，在同一宿主网络环境复核实际 DNS 候选：空集合、超过64项、地址族不符或任一非公网地址都在连接前失败。普通工具批准不能放开这些目的地。正式宿主的自动选择、备用用户配置和精确失败码归 [Service](../../../../../apps/service/README.md)及[手册](../../../../../docs/handbook/features/models-and-configuration.md#网页网络配置)。2026-10-25 Windows x64／Bun1.4.3 原 GitHub API 请求的 DNS 返回 Fake-IP，旧 port 在 `beforeConnect` 前拒绝；新版在不修改本机网络设置下自动选择已登记代理，真实解析后成功读取 `github.com/octocat/Hello-World`（HTTP200，226,219字节）。同一 API 另见 HTTP403 或超时，不能以网页成功承诺 API 配额或远端稳定性。

robots 检查对初始 URL 使用 [RFC 9309 的匹配规则](https://www.rfc-editor.org/rfc/rfc9309.html#section-2.2)，合并适用于 KiteCode 产品标识的组，仅在没有匹配组时采用通用组。规则对规范化的路径和查询部分匹配，支持 `*` 和结尾 `$`，最长匹配生效，同长优先 `Allow`。远端模式按字面片段匹配。拒绝结果使用 `details.code: web_robots_denied` 和 `details.origin`，可读内容说明该站点的规则及页面尚未请求，不回显路径、查询或规则原文。早期仅含错误码的历史结果沿通用失败说明呈现。

规则以 `/` 开头，例如 `/*.pdf$`。URL 路径及查询中的字面 `*` 和 `$` 在比较时分别按 `%2A` 和 `%24` 匹配，规则里的未编码 `*` 和末尾 `$` 仍作通配符和结尾锚点；非末尾 `$` 按字面 `%24` 匹配。

最多读取 500 KB 完整规则文本，没有固定 100 条规则裁剪；缓存为 5 分钟、200 个 origin，读取失败/超时采用宽松回退，取消仍向外传播。同 origin 请求在可取消的 500ms 域名队列等待；队列项会释放和移除，不设累计 hostname 预算。

固定地址 port 在一次 Tool 调用内保留初始同源 robots 已验证的候选列表供正文初始请求使用一次，绑定原 URL、Execution、Session 和 Store。每次资源请求仍独立准入并在 socket 前持久审计；跳转、其他调用和解析失败均不复用。初始 robots 的准入与解析只消耗总时限，3 秒 robots 传输预算在已验证候选就绪后开始，覆盖 robots 连接、正文和后续 robots 跳转。没有请求 scope 的显式网络 port 沿原预算。已知失败的原结果保留错误码并记录 `details.stage` 和 `details.resource`，不回显 DNS 响应或请求 URL。

网络取消先将已交付的 Web 响应体置为失败，再移除监听并销毁所属 socket/解压器。压缩消息可能已经完整接收而解码读取仍在等待，不能仅依赖 `IncomingMessage.aborted`：单独销毁解压器会留下未结算的 `reader.read()`，普通 Tool 的总时限也不能解除该等待。[网络回归](../../../test/isolated/web-fetch/network.test.ts)在 Linux/Bun1.4.2 通过真实 loopback 覆盖 gzip/deflate/br 的响应后与首块后取消、兄弟隔离，以及受控 Tool 执行的准确取消；[代理回归](../../../test/isolated/web-fetch/proxy.test.ts)覆盖 HTTP/HTTPS CONNECT 的解码读取结算与所属 socket 关闭。Tool 仍依据原 signal 区分 `web_cancelled`/`web_timeout`，不把局部响应体或资源销毁当成成功；这些夹具不证明远端工作已停止或其他平台的原生资格。

[Core 回归](../../../test/isolated/web-fetch/core.test.ts)用实际 loopback 响应延迟16秒，确认省略时限后超过旧15秒门槛仍成功并向下一Model交付完整正文；同文件继续核显式10ms／1200ms时限、socket关闭、准确取消及清理未知。[默认Service回归](../../../../../apps/service/test/isolated/default-web-fetch.test.ts)另核缺少默认时限字段的旧快照在凭据、Provider和Store效果前拒绝冷恢复，不悄悄更换预算。2026-10-25 Windows x64／Bun1.4.3，本轮Core、默认Web与配置三文件15项／324断言通过，Agent／Service类型及构建通过；不将本机延迟fixture当成远端网站稳定性或其他平台资格。

parser 在自有 Worker 中运行。Node 宿主通过 `node:worker_threads` 创建该 Worker，解析使用被动 JSDOM/Readability/Turndown，不执行脚本、不加载子资源、不转发 DOM 诊断。构建生成 `dist/tools/web-fetch/extractor-worker.js` 及 `extractor-worker.sha256`。源码运行同样定位这个已构建 asset，没有 TypeScript/raw parser 回退。asset 缺失或 SHA 不匹配会在网络 I/O 前局部失败，parser 身份写入 result details。macOS 的结果、原错误或准确取消在[原 Worker owner](../../platform/process/owned-worker.ts)确认原 Mach 权死名和准确释放后才结束；可信同步 preload 不改原 main、相对 import、hash 或一次输入，最早已创建取消也先交接原权再请求终止。五秒独立收尾预算包括原身份取得和终态观察，缺证据保失败；原错误与清理错误同时保留。清理未知由 Core 持久化为原 Tool 的 `outcome_unknown`，取消或超时均无法覆盖该结果。普通 Run 的下一次模型请求收到原调用的未知结果；同批尚未派发的后继工具停止。Run 本身已取消时，结算原结果后结束，不再发起模型请求。[Core 回归](../../../test/isolated/web-fetch/core.test.ts)验证取消和冷读，[执行循环回归](../../../test/isolated/execution/loop-tool-results.test.ts)验证同批后继停止及下一模型的结果交付。Win/Linux 原路径及未闭合资格保持。单线程收尾不提供 DOM 峰值内存上限，也不证明整个 Runtime 内存回收。

纯 `webExtractorAsset()` 和 `webExtractorAssets()` 返回实际选定 Worker、同名 `.sha256` companion 及固定 observer preload／准确 source leaves或built chunk的绝对位置，不读取文件、不打开 Worker。实际 loader 使用同一 getter 核验原 parser 完整字节；默认 Service 从准确 metadata 建立 Files 保护范围。显式可信 custom extractor 不加载默认 Worker，也不把默认位置当成其运行证明；固定 observer 与 SQLite 共用，宿主另行提供 custom 运行资产。准确文件和验证过的 terminal closure 属于资产身份，任意 bundle 的父目录不自动成为保护范围。

正式 Service 通过 binding factory 为每个 Run 创建被动 descriptor及 disposer；真正的 extractor scope在已经授权的 Tool execute内、prepare之前才取得，prepare hash和extract使用同一个 scope。默认 scope保实际创建的 Worker与原 termination Promise，只有准确收尾成功才移除；close先封门并取消本 scope的解析，独立尝试全部原 Worker，失败及其 owner保持，重复 close复用原结果。该 disposer接入已有 Run binding lease；普通 Tool保存 unknown不等于资源已关闭，清理失败仍阻止 Runtime关闭及 Profile维护锁交接。没有 Core的Web类别分支或全局资源注册表。

网络 port、robots cache和同 origin队列仍由宿主工厂共享，关闭一个 Run不取消另一个 scope。没有 `bind` 的可信 custom extractor保持宿主所有权，Run不会调用它的 `close`；低层 `createWebFetchExtension` 的调用者自行承担所属资源寿命。[scope隔离测试](../../../test/isolated/web-fetch/binding.test.ts)核实际 parser等待HTTP时的准确关闭、兄弟完整正文及custom宿主归属；[正式清理未知测试](../../../../../apps/service/test/isolated/web-fetch-cleanup-ownership.test.ts)核原 Tool 未知结果交付给同一 Run 的下一次模型请求、Service 和 Runtime 关闭失败、维护锁仍被占用，以及所属进程实际退出后的完整冷读。故障fixture只注入原 JavaScript terminate失败，不能授原生OS API失败或全Runtime资源资格；通用assembly准备／清理双失败现按[生命周期owner](../../lifecycle.README.md)的明确类型交接，完整资源观测与其他producer资格仍保门禁。

超过 64 KiB 的正文通过普通 Tool 的 Artifact publisher 发布，保留原 public scope 和 `modelContent` UTF-8 引用；下一普通 Model checkpoint 解析完整选定正文。较小正文保持 inline。缺少 Artifact 能力时明确失败，不隐式裁剪。Artifact hash/authority 和 ModelBody 处理仍由 Core 负责。

验证覆盖实际 macOS loopback Node socket、假主机 DNS pinning、混合地址拒绝、解压超界、实际 socket 取消/隔离，以及真实 SQLite/Core/Artifact/被动 Worker，见 [network 测试](../../../test/isolated/web-fetch/network.test.ts)、[Core 测试](../../../test/isolated/web-fetch/core.test.ts)和 [asset 测试](../../../test/isolated/web-fetch/assets.test.ts)。资源策略由可信 fixture 提供，不证明通用宿主权限或 DNS 策略服务已完成。

[包外完整 manifest 测试](../../../../../tests/isolated/unified-agent/built-package.test.ts)已在 macOS/Bun 1.4.2 实际执行通过（`bun test tests/isolated/unified-agent/built-package.test.ts`，1 pass、46 个 Bun expect 调用）。它在源码树外构建并解析 17 个公开入口，通过公开默认配置和本机 compatible 模型调用普通 `web_fetch`，实际使用第四个 Worker asset 完成 HTML→Readability→Markdown，读取超过 64 KiB 的完整 Artifact 并核实原 execution scope、Store、SHA、Tool 终态和下一 Model 的完整正文。测试还移走私有包 Worker，确认新调用返回 `web_parser_unavailable`，网络和准入计数不增加，恢复 asset 后完成清理；原 SQLite Worker、Shell/MCP guardian、Skills、Client 和 Service 组合仍保留。外部 npm 依赖链接自已安装模块，这不构成新机安装资格。

[代理回归](../../../test/isolated/web-fetch/proxy.test.ts)在 Windows x64／Bun1.4.3 使用隔离 HTTP/HTTPS CONNECT、真实 TLS 和仅 fixture 信任的测试证书，核原 Host/SNI、错误主机和未信任证书拒绝、Fake-IP 自动恢复、显式 wire DNS、私网/混合/literal 拒绝、伪造响应、DNS HTTP 跳转拒绝、CONNECT 407无直连回退和准确取消/兄弟隔离。普通 Core 测试另核代理后的公开跳转与私网跳转在连接前拒绝。Windows 环境/已登记代理及真实 GitHub 网页探测已验证。macOS 实机证据见下文。PAC/WPAD、SOCKS、代理认证、系统没有暴露的入口仍不在支持范围。

2026-11-11 Windows x64／Bun 1.4.4，源码实测：系统 HTTP 代理下 Google 首页通过自动 DNS 复核取得正文。关闭 TUN 后，普通直连读取 `example.com` 成功，Google 的异常候选在 `destination_check` 阶段被拒绝且未连接目标。启用真实 Meta TUN 后，仅 TUN 和 TUN 加系统代理均读取了这两个站点。每次成功的同源抓取只做一轮解析，robots 和正文各自留下连接前审计。

2026-11-12 macOS arm64 27.2.1／Bun 1.4.4，在 `c7b75b562` 加当前 [Service 代理修复](../../../../../apps/service/src/web-fetch-proxy.ts)的源码上，通过默认 Service 网页工具工厂探测。关闭 TUN，ClashX Meta 在系统同时登记 HTTP、HTTPS 和 SOCKS。自动模式由真实 `scutil --proxy` 选中 `http://127.0.0.1:7890`，读取 `example.com` 与 `www.google.com` 的提取正文。Google 的系统候选含 `2001::1`，连接审计使用 HTTPS DNS 复核后的公网地址。两个站点均各做一轮系统解析，并分别记录 robots 和正文的连接前审计。此前同机强制直连时 Example 成功、Google 在目的地址检查阶段被拒绝；仅 TUN 时两个站点均从 Fake-IP 恢复后成功。

完整响应、字符串、DOM 和 Artifact 可能同时驻留内存，不宣称固定内存流式处理。普通远端网页数据是低信任内容；这个 leaf 不是 Shell/MCP 进程的网络 sandbox。
