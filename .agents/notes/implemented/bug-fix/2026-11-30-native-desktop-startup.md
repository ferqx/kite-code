# Agent Note: Native 桌面启动与失败反馈

Status: implemented

## Problem

Windows 正式安装首次启动后，Electron 的 Crashpad 写入 `electron/debug.log`。原生启动器把它视为发布清单变化，拒绝后续启动。外层 `Kite.exe` 只确认创建了启动器进程，隐藏启动抛出的错误没有抵达桌面。用户要求 Windows 和 macOS 普通启动不受无关附加文件影响，并能看到实际启动失败的原因。

## Decision

Windows 原生启动器、Native 验证器、Main 原生访问层和配套 Service 允许启动目录存在普通附加文件。声明对象的原身份、文件字节和权限仍可逐一确认。Windows 和 Electron 可能解析的运行时条目、包解析入口和 Git 的专用空 hooks 目录按原使用要求检查。允许增添普通文件的启动 owner 根据目录对象身份确认路径，继续观察会影响加载的目录项。第一跳 Electron 启动前清除独立进程继承的 Crashpad 和日志环境。

隐藏启动时，由原生启动器接收固定格式的失败代码和界面已显示信号。已有 UI 接管后，由所属 UI 表达失败。启动器在系统弹窗显示确认到的早期失败原因、必要的错误代码或退出码。进程创建成功继续由启动器观察其结果。

macOS 普通 Native 启动由 Main 和 Service 读取两层运行时清单，以及实际选中的入口和 SQLite 信息。完整内容校验归构建与发行流程。平台路径分别由 [Native owner](../../../../apps/desktop/docs/native-release.md)记录。

## Alternatives considered

- 只在原安装中清理 `debug.log` 能恢复一次启动，不能处理其它普通附加文件或隐藏的失败。
- 将整个运行目录交给系统加载会让未声明模块影响实际启动，因此对 Windows 存在隐式解析的入口保留校验。
- 在 macOS 每次启动时重做完整归档校验增加用户等待，并把本地附加文件当成发布错误。完整归档校验继续留在对应发行入口。

## Consequences

本决定部分调整 [Windows 原闭包成本决定](2026-10-17-windows-bundle-admission-cost.md)对桌面启动目录项的要求。验证、打包和维护按各自的所有权和清单合同执行。普通附加文件不要求用户清除。Windows 启动失败可由原生对话框提供原因，macOS 行为由不枚举客户端目录的启动契约覆盖。
