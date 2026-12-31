# Kite 内置办公能力

`@kite-ai/office` 是随 Agent 构建的私有工作区。用户安装 Kite 即获得[内置办公技能](../../docs/handbook/features/extensions.md)和对应平台的 OfficeCLI。源码工作区只依赖本包文件和 Node 标准库，构建脚本使用 Bun。

## 技能和资源

[技能目录](src/skills/catalog.ts)从[固定清单](assets/manifest.json)读取 DOCX、XLSX、PPTX 和 PDF 的元数据。前三者沿用 OfficeCLI 上游修订，PDF 使用独立修订。技能版本包含修订、键、声明文件和附加正文。调整[资源](assets/skills/)时同步清单中的字节数和 SHA-256。构建只复制声明文件，运行时校验后只向知识源返回声明的文本。

[Agent 适配器](../agent/src/skills/office-source.ts)将办公技能接入[内置和外置技能共用的加载器](../agent/src/skills/loader.ts)。Office 提供技能键、版本、声明路径和经过校验的文本，Agent 生成内置身份和资源 ID，管理发现、能力检查和生命周期。[Service](../../apps/service/src/system-skills.ts)沿用内置技能注册表发布系统副本。运行时只从本包源码或随包的 `skills/office` 读取原始资源，不搜索用户工作区。

## OfficeCLI 与构建

[平台资产](src/officecli/runtime.ts)定义固定版本和摘要，支持 Windows x64、macOS arm64 和 x64。[构建入口](scripts/build-assets.ts)提供技能复制、许可和[已校验的程序下载及缓存](scripts/prepare-officecli.ts)。单包构建输出模块与技能。Kite 默认构建由 [Agent](../agent/src/jobs/prepare-shell-tools.ts)把当前平台的 OfficeCLI 与 ripgrep 写入同一工具目录，最后发布清单。开发热重载和正式制品都将 Office 运行时代码打入 Agent，无需单独安装工作区。

[宿主适配器](../agent/src/jobs/officecli-runtime.ts)定位可信目录并计算启动身份，Office 核对发行信息和签名后摘要。Shell 授权、进程管理、PDF Worker 和文件交付由 Agent 负责。预览由 [Desktop](../../apps/desktop/scripts/build-office-previews.ts) 构建。

## 验证

在本目录运行 `bun run test` 检查[平台选择](test/isolated/officecli.test.ts)和[脱离源码后的资源读取及损坏拒绝](test/isolated/skills.test.ts)。根目录的 `bun run build` 验证默认集成。另见[随包工具](../agent/test/isolated/jobs/ripgrep-package.test.ts)、[技能和文档](../agent/test/isolated/tools/documents/office.test.ts)及[系统技能发布](../../apps/service/test/isolated/system-skills.test.ts)回归。
