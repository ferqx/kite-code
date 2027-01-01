# 工作区文件与检查点边界

状态：active

读取时机：修改文件读取、编辑、写入、工作区身份、检查点或恢复操作时。

验证：[文件回归](../../packages/agent/test/isolated/files) · [文件编辑与恢复](../../packages/agent/test/isolated/recovery/file-edit-batch-history.test.ts) · [Service 文件授权](../../apps/service/test/isolated/full-external-files.test.ts)

[项目写回](../../packages/agent/src/jobs/project-commit.ts)在宿主内部使用 [Files](../../packages/agent/src/tools/files.ts) 的固定句柄分块读取与条件发布。逐块检查取消，前后核对版本与摘要。覆盖与回滚大文件时异步核实完整摘要，提交前在固定父目录内同步复核版本。此路径没有固定文件字节上限，不向模型或远端新增文件操作。桌面预览按原授权取数据，原件、会话快照及展示缓存的身份分别核实。

V1.3 正式 Service 的 Files 工具及检查点恢复沿 `@kite-ai/agent/files`、原 Core 派发和可信 Workspace scope。共享六工具、完整正文、baseline、预览及 restore／remove 的当前合同归 [Files owner](../../packages/agent/src/tools/files/README.md)。[平台分派](../../packages/agent/src/tools/files-io.ts)现接 POSIX 原 FD 和 Windows x64 原 HANDLE；Windows 不改普通 Workspace 既有 DACL，拒绝 reparse／名称等价绕过，实际原生和安装版资格仍未完成。

`files.write@3` 的 create-only 工作区写入可以在原父能力下逐组件创建缺失目录；不使用 ambient recursive mkdir，不越过链接或本次授权范围，不改已有 ACL。外部新建使用同一父目录校验，覆盖、编辑和 byte recovery 不扩张目录创建范围；新建目录不归文件恢复删除。取得／关闭不确定仍进入原 unknown 而不重放，当前机制、验证和原生 ABI 归上述 Files owner。

当前验证使用[现有隔离 runner](../../scripts/test-plan.ts)，按[默认执行与隔离](../../tests/README.md#默认执行与隔离)独立运行 `packages/agent/test/isolated/files` 及 Service 原 Files／checkpoint 完整文件；Windows 原生用例必须在 actual win32 运行，不因 backend unavailable 而 skip。Windows file flush／目录身份核对不宣称 POSIX directory fsync或断电持久性，来源和 unknown 约束不变。

读取、写入准备和提交必须使用相同的目标语义。检查真实工作根、路径分量、链接与文件身份，保留解码和换行语义；不能凭路径相同、显示内容相同或已批准就覆盖后来替换的对象。读取工作区外文件不生成工作区编辑资格。批次内逐项准备后，最终派发仍须核对共同基线。

恢复只按[原文件检查点](../../packages/agent/src/business/file-checkpoints/README.md)与已确认的发布事实执行，不能将发布后记录失败当成从未写入。工作区信任、文件授权与实际沙箱分别见[信任范围](workspace-trust.md)、[授权](authorization.md)和[执行边界](execution-boundary.md)。
