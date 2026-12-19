# Agent Note: 保留 Desktop DB11–13 的离线备份

Status: implemented

## Problem

Desktop 私有库先后增加了输入队列意图、轮次已读记录和包含分块附件 BLOB 的草稿。运行中的 Main 还以 SQLite rowid 顺序读取较新的普通 caller 记录。旧维护清单最多接纳 DB10，Profile 已正常关闭时仍无法备份新增事实。

## Decision

closed manifest v21 专门绑定准确的 DB11–13 与有登记时的工作文件清单。使用原维护排他锁与 DB/WAL 实体证明，对私有副本结算 WAL 并保留 rowid。附件 BLOB 随原 DB13 采集，独立核连续分块、完整 SHA-256、原草稿与申请范围。恢复使用原 journal 在一套候选内保留私有库与已登记工作文件，旧身份保留在原记录。准确合同和证据归[维护 owner](../../../../packages/agent/src/maintenance/README.md#desktop-db1113-与-manifest-v21)。

## Alternatives considered

- 延用 v19 或 v20 的版本标签会将未经这些清单授权的 DB 结构混入旧格式。两种原语法继续独立。
- 延用 Desktop 的 `VACUUM INTO` 容许重分配 rowid，不能直接证明现行 caller 顺序保留。结算 WAL 的私有副本保留同一物理键。
- 单独导出附件字节需要另一套文件所有权、复原及篡改核验；现有 BLOB 和元数据已共享同一个 SQLite 事务。

## Consequences

备份通过原外部 Profile 锁保证已确认离线，并完整读取附件数据核验内容。跨工作文件与私有库仍按各自采集点核验，恢复发布采用原统一 journal。v21 的 Desktop 采集替代[原离线备份决定](2026-10-02-offline-profile-backup.md)中的 Desktop VACUUM 路径，Core 和已支持的历史格式沿用各自合同。
