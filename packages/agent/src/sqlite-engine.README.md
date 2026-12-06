# SQLite engine assets

## Electron Node 运行时

开发构建与新建 POSIX 发行候选校验固定 SQLite 3.53.4 源码，并在 Agent 的 `storage/node-engine/` 生成动态库及选择元数据。Windows x64 开发构建使用现有 MSVC 准备入口。Node 父进程在读取 Profile 前验证路径、文件摘要及实际 SQLite source ID，缺少或无法验证固定资产时报错。每个 SQLite Worker 用父进程给出的选择独立验证并加载。[Core 驱动](storage/sqlite/node-database.ts)通过 Koffi 调用 SQLite C API，保留 `SQLITE_OPEN_NOFOLLOW`、WAL、64 位游标与严格关闭确认。正式打开、只读预检和维护仍使用同一受校验的引擎和现有 schema 准入。Desktop Main 的私有界面数据使用 Electron 的 `node:sqlite`。 [引擎准入](sqlite-engine.ts) · [Store 生命周期](storage/README.md#store-关闭未确认时的锁归属)

本机 macOS arm64 已在 Electron 44.3.0 的 Node 24.20.0 下核对两个 Store Worker 并发写入、关闭后只读冷开及符号链接拒绝。`bun run test:runtime:node` 通过公开 CLI 和 Store 冷读入口复验流式回复、原会话身份与文本开头的 U+FEFF。另一次隔离探针在独立进程占用 WAL 写锁时验证原命令仍可读取，取消在锁释放后才持久确认，关闭排空 8 次已准入写入，同 Store 重开保留原取消和全部写入。该探针使用本机开发构建，原结果为 `dist/acceptance/macos-desktop-test-contracts.KUuI8yVc/electron-node-sqlite-worker-close-audit.log`。 [Electron Node 回归](../../../tests/e2e/electron-node-runtime.test.ts)

## Bun 运行时及历史发行验证


The public `@kite-ai/agent/sqlite-engine` module verifies manifest and asset integrity and measures the selected runtime engine. Manifest parsing and `verifySqliteEngineAsset` run before a database is opened. Bun SQLite is loaded on initialization or measurement in the Bun branch. Publisher authentication and review of engine versions, upstream fixes and backports belong to the release controls.

The compiled package's fixed `storage/engine/` directory contains closed `engine-selection.json` (`{version:1,manifestSha256}`), `engine-manifest.json`, and, for a dynamic selection, the named library. Dynamic manifests retain the closed library/size/SHA shape. Builtin manifests instead contain `linkage:'builtin'` and no library fields. Both pin target, driver and exact SQLite version/source ID. Any present engine directory with missing or invalid metadata fails; only complete absence permits `development_no_selection`.

`initializeDefaultSqliteEngine()` runs before public Store profile access, preflight or Worker creation. An explicitly initialized source host revalidates its original selection rather than relabeling an unselected development engine. Dynamic initialization is macOS-only and calls `Database.setCustomSQLite` exactly once, before the first DB. Missing assets, late initialization and mismatched identity reject without retry or builtin fallback. A failed initialization also blocks later default initialization in that module.

Bun's chosen native library is shared across Workers in the same OS process. The private Worker open message contains only the actual parent's selection (or null for unqualified development). A Worker validates those assets and measures its existing engine; it does not repeat the setter. Builtin initialization measures the embedded engine without changing it: it does not pretend to detect whether another caller previously opened a DB. Linux/Windows builtin support can use the same metadata contract, but actual platform and fixed-source release evidence remains separate.

Maintenance's raw source/normalization/UI-validation connections use the same host initializer. No Store schema, SQL business record, HTTP request, JSONC field or Model engine-selection authority is added. Node/Electron `node:sqlite` remains a separate embedded engine; this Bun selection is not its qualification.

Focused qualification uses an owned copy of the existing macOS 3.51.3 library, relocation, exact source measurement, a shared Worker, two public Store Workers with concurrent WAL writes, backup/restore and cold readonly lookup. Compiled malformed-sidecar probes reject before any profile creation. Builtin observation is tested against the actual current engine and explicitly does not claim a release fix. These tests do not replace a complete release producer, platform CI or the Native embedded-engine proof. Asset validation and a noncooperating external edit are not an atomic OS operation; formal runtime integrity and use leases belong to the enclosing verified bundle.

Linux 当前安装链另以 Bun 1.4.2 builtin 实测 SQLite 3.53.2 的准确官方 source ID，并由完整 Terminal manifest 与 selected metadata 绑定。已审查集合仍由 [Service release identity](../../../apps/service/src/sqlite-release-assets.ts)负责，版本或 builtin 观察本身不构成资格。[完整安装测试](../../../tests/isolated/unified-agent/terminal-bundle.test.ts)在源码外候选中核两个 Worker 的 24 次 WAL 写、实际 installed CLI 离线备份/恢复和 cold readonly 原历史；环境为 Ubuntu x64 用户空间经 Apple Silicon Docker VM 仿真。完整范围与原生 CI 未验边界归 [Terminal owner](../../../apps/cli/docs/terminal-release.md#linux-当前引擎与安装维护链)，不能由该结果放行 Node/Electron、Windows 或整个发行。
