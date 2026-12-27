# Agent Note: Windows 桌面端继承宿主环境

Status: implemented

## Problem

桌面端启动 Service 时丢失了 ProgramFiles(x86)，导致普通 Shell 中的 Visual Studio 预检无法定位已安装的 vswhere.exe。其他工具也可能依赖自定义变量。

## Decision

Windows 和 macOS 桌面及终端客户端在[配对启动](../../../../apps/service/src/paired.ts)时继承父进程的普通环境。该决定替代[统一用户配置](2026-10-15-single-user-configuration.md)中这些配对宿主不继承模型密钥环境变量的约定。凭据存储、加载器启动选项、受管脚本和专用工作进程的规则继续有效。

普通 Shell 为每种解释器保留独立的启动路径。宿主已有路径优先，静态用户配置和明确安装位置只补充缺项。[Windows](../../../../apps/service/src/windows-tool-directories.ts) 和 [macOS](../../../../apps/service/src/macos-tool-directories.ts) 依据目录变量、Shell 方言和实际可执行文件发现工具。只参与配置文件中 PATH 插值的普通目录变量不会自动成为安装根。自动补充范围限于安装根和直接子目录，同名候选需要明确选择。[受管脚本](../../../../packages/agent/src/jobs/static-preview.ts)也按该路径选择解释器，避免同一会话因执行方式不同而选到另一个版本。受管来宾仍只接收既定的有限输入。

默认宿主每次创建 Shell 配置前按[当前工作区及工作树](../../../../apps/service/src/workspace-shell-environment.ts)隔离启动进程的仓库、包脚本及项目工具状态。已登记的项目目录和本会话的历史执行根只用于排除其他项目的路径，不会被放入命令的环境。按执行根版本共用审批和派发配置，避免退出多个嵌套工作树后仍选到旧工具。安装别名按实际目标再次核对归属，工作区筛选完成后再判断同名冲突。命令查找未命中时，[本地候选](../../../../packages/agent/src/jobs/windows-command-lookup.ts)只作为原 Job 的观察结果交给 Agent，使用候选需另行授权。

## Alternatives considered

- 直接把项目目录或包启动目录加入每条命令的 PATH，会让项目文件影响无关命令的解析。把同一份启动环境用于所有项目，则可能在另一个工作区内成功执行针对旧仓库的命令。
- 按产品名维护安装变量、子目录和启动文件的对应表，无法发现用户自己的工具和非标准目录结构。扫描整盘则可能选中项目里的程序，启动耗时也难以控制。
- 在发现阶段加载用户初始化脚本会在命令授权前执行任意代码。因此只接受能静态求值的声明，动态切换和激活由启动 Kite 的终端完成。
- 逐个补充系统变量或在环境较大时退回白名单，都会遗漏自定义工具和项目归属信息。普通命令按实际内容传输，操作系统拒绝启动时保留失败原因，不丢弃变量重试。
- 经私有 stdin 单独传递 Shell 环境需要维护第二份环境和额外启动字段，用户明确选择直接继承。

## Consequences

Service 和普通 Shell 均可读取宿主已有的密钥，运行时选项也可能影响启动。命令的临时目录、网络策略和工具路径仍由执行器设置。[子进程测试](../../../../apps/service/test/isolated/paired-proxy.test.ts)覆盖变量继承、空值和运行时加载选项。
