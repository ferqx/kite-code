# Agent Note: 桌面浏览面板地址建议保留输入焦点

Status: implemented

## Problem

新标签页搜索框和网页上方的地址栏都要在用户继续输入时筛选历史。用户反馈 Chromium 的候选弹窗文字过重、边缘生硬。网页是独立原生视图，建议出现时还要保持网页尺寸和阅读位置稳定。

## Decision

Windows 使用所属 Root 的非激活 Win32 弹窗与列表框。macOS 复用相同的候选选择接口，在所属窗口上方显示非激活 [AppKit 子面板](../../../../apps/desktop/native/macos/address-popup.m)。输入、输入法、方向键和提交保留在地址栏，Main 核对当前 Root、焦点与已保存的历史。更新复用弹窗，旧请求失效，鼠标只回传当前行号，导航仍走原有手动入口。实现见[原生窗口](../../../../apps/desktop/native/windows-access/README.md#地址建议)和[主进程](../../../../apps/desktop/electron/browser-address-popup.ts)。

## Alternatives considered

- Chromium 的 `datalist` 能维持输入，但弹窗外观无法随客户端调整，保留给其他平台和原生弹层不可用时。
- 普通菜单在展开期间占用键盘，不能让用户直接在原地址栏持续输入并更新选项。
- 把历史列表插入工具栏会改变网页尺寸。仅在 Root 中绘制浮层也不能保证覆盖独立网页视图。

## Consequences

Windows 和 macOS 均需同时构建原生模块和 Main。macOS 的坐标换算由内容视图按点完成，避免重复叠加 Retina 比例。签名会改变模块字节，因此必须在记录摘要前完成。原生模块没有导航权限，页面进程也不接收历史。新窗口的 DPI、失焦撤回、候选变化及延迟选择需在[实际浏览面板](../../../../apps/desktop/test/isolated/native-browser.test.ts)和[主进程回归](../../../../apps/desktop/test/isolated/native-browser-capture.test.ts)中分别核对。
