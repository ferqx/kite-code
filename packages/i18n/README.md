# @kite-ai/i18n

桌面客户端的语言注册、资源和纯翻译函数。包内源码仅使用相对导入，不依赖 React、Electron 或客户端状态。

## 桌面端国际化

桌面端的[语言注册与匹配](src/locale.ts)只包含元数据和纯函数，隔离窗口预加载脚本也可以使用。英文[资源入口](src/locales/en-US/index.ts)定义命名空间和键，所有区域使用同一份[类型和查找逻辑](src/resources.ts)。[React 入口](../ui/src/desktop/i18n.tsx)负责订阅、持久化和切换。历史预处理只通过 desktop/messages 使用展示函数，避免载入完整窗口组件。

新增语言只需要资源和注册信息。

数量文案使用完整句子。需要区分单复数时，参照[英文数量资源](src/locales/en-US/plurals.ts)为对应语言添加变体，并在 [resources.ts](src/resources.ts) 的 plurals 中注册。count 指定数量参数名，Intl.PluralRules 根据语言和数值选择变体。未提供对应变体时使用该语言的基础文案。

1. 在 [locales](src/locales) 下按英文目录结构新建 BCP 47 区域目录，翻译各功能文件中的值，保留键和插值参数。不要翻译用户内容、模型原文、工具标识或历史协议。
2. 在 [locale.ts](src/locale.ts) 的 languages 登记区域标识和语言自称，在 [resources.ts](src/resources.ts) 的 resources 注册资源包。语言选择器、系统语言匹配、原生菜单和窗口同步使用同一注册信息。未匹配的语言使用英语。
3. 运行 [桌面词典测试](test/language.test.ts) 和 [窗口同步测试](../../apps/desktop/test/native-language.test.ts)。检查窄窗口、按钮文字和图标对齐，并验证语言切换后保留输入和阅读位置。

组件用 useTranslation 绑定命名空间。非 React 展示逻辑使用显式传入区域的 translate 或 translator，需要当前窗口偏好时使用 displayText。状态判断、筛选和缓存身份使用结构化数据，避免比较译文。区域字体由根元素的 lang 决定。
