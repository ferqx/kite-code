# Cline Marketplace metadata snapshot

- Upstream: [Cline Marketplace](https://github.com/cline/marketplace) and its [published v1 JSON](https://cline.github.io/marketplace/catalog.json)
- Published generatedAt: 2026-09-18T20:15:28.359Z; verified retrieval 2026-11-28; SHA-256: 187ebe2b130e25f261a805cc5930a19e275ece2c34ab21bd9df966a566b9848c
- Metadata license: Apache-2.0, © 2026 Cline Bot Inc. Copy: [cline-LICENSE.txt](cline-LICENSE.txt), retrieved from the upstream project's published LICENSE.
- The bundled JSON is unchanged. For display only, generic MCP taglines beginning with “Connect Cline to” omit the catalog brand; publisher names and actual product names remain intact. Kite derives display and compatibility metadata in [native-cline-catalog.ts](../native-cline-catalog.ts), does not distribute third-party packages or icons here, and never executes the command or replays local arguments from the catalogue. The original entries link to the publishers; each source's license remains independent.
- Refresh by retrieving the public JSON as data, verifying its schema and declared vs actual counts, keeping the raw file intact, recording the new hash and dates here, then rerunning the parser and native interaction tests. No runtime download is required to browse a bundled snapshot.

## Kite 的 GitHub 精选

[github-curated.json](github-curated.json) 是随客户端发布的人工筛选快照。日期和仓库星数仅供维护和选品，记录的是 GitHub 页面显示的近似值，不展示为条目评分。`starScope` 区分条目所属独立项目、父项目和技能集合；优先查看高星项目，再核对具体 MCP 或 `SKILL.md`、来源、重复项与使用前提，不把框架或 Awesome 榜单当作可添加能力。

新增条目使用仓库原始来源。已有市场条目通过 `catalogId` 精确归并，保留原标识和安装路径；同名但不同来源的技能留待评估，不覆盖现有技能。仅为有明确远程地址的 MCP 或可单独导入的技能提供原有设置入口；需部署、依赖其他技能或未核实可独立导入的只展示来源。快照不分发第三方技能文件或本地命令，浏览、筛选和搜索不请求 GitHub。

## Bilingual market descriptions

[mcp-descriptions.json](mcp-descriptions.json) stores Kite-written summaries keyed by the exact MCP catalog ID, with the maintainer documentation used to verify each entry. Each locale has a separate short list line and detail paragraph. Only claims supported by the matching MCP source belong here; configuration, availability and origin keep their existing owners. Items without a verified record retain the upstream copy.

[skill-descriptions.json](skill-descriptions.json) uses the same schema for marketplace skills. Verify against the publisher's exact `SKILL.md`, summarize its use case, and keep prerequisites accurate. The installed skill, its registration, and execution are unaffected.

The catalog uses the client-provided language for both list and detail. The desktop client currently defaults to Chinese and has no separate marketplace language control.
