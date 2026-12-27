# Agent Note: 共享选择器浮层样式

Status: implemented

## Problem

设置选择器、项目／分支、模型选择和文件操作都显示浮层。各处分别设置面板底色、圆角和行距，导致同一客户端内的外观不一致。用户要求统一全局 Select 面板并形成规范。

## Decision

在 [共享 UI 样式](../../../../packages/ui/src/desktop/selection-popup.css)集中定义面板外观和基础选项尺寸。Select、DropdownMenu 和选择型 Popover 按原有语义接入。页面可指定业务所需的宽度上限、对齐方向和分栏。长列表由浮层内的列表视口承接滚动。

## Alternatives considered

- 在各页面分别覆盖外观。页面能够迅速对照截图调整，后续新增入口还要重新维护一致性。
- 将这些入口改成一种选择控件。设置字段、执行动作与可搜索的模型分组分别依赖选值、命令和搜索框内的键盘导航。模型列表采用分组直选后，提示词输入框还需要在选模后保留滑块，定时任务的独立档位菜单则应在选择后收起。

## Consequences

新入口复用共享面板并沿用 [桌面规范](../../../../docs/handbook/clients/desktop/README.md#选择器浮层)。[文件预览菜单](../feature/2026-11-30-file-preview-open-actions.md)继续使用独立可信浮层和原应用图标。面板样式可在宿主与可信浮层中复用，定位和业务作用域继续由原组件处理。
