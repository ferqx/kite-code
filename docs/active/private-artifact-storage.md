# 私有制品、原始正文与交付

状态：active

读取时机：修改制品引用、封存、原始模型正文、工作副本、访问权限或回收时。

验证：[引用与作用域](../../packages/agent/test/isolated/artifacts/context.test.ts) · [模型正文](../../packages/agent/test/isolated/model-body/model-body.test.ts) · [完整性](../../packages/agent/test/isolated/storage/artifact-verification.test.ts)

## 当前统一 Agent 的轨迹材料

只读取具有当前协议身份的轨迹和交付记录。原 Store、会话或定位符无法验证时拒绝读取。历史操作记录不再生成交付文件，维护清理只处理 Planning 登记的工作文件和可回收缓存。

[Trajectory Evidence](../../packages/agent/src/trajectory/README.md)封存原 Model input／output head、Files 原变更 receipt、Tool result 和 Job 输出检查点，不新增 Blob ref 生命周期或“未采用 head”GC。已登记不可变引用按原 Session 保留；独立登记但没有成为业务 head 的合法 Artifact 不因本功能清理，未登记物理 orphan 沿原 GC。恢复保留原事实来源和材料身份，新提交使用新 Store 来源。

第一方读取经过相应 typed owner，通用 Artifact 权限不能下载私有模型封装／opaque continuation。每份公开 view 有独立 SHA／总长／转换标记，分片重核原来源和主体；缺失／损坏／回收明确失败，不以当前行或当前磁盘补旧游标。轨迹导出只复制选择时获准的公开 view，离线打开不初始化 Runtime、不恢复旧执行。消费者已复制的自包含材料与原生命周期分离，未来外发仍受独立任务／Trace grant 约束。

## 当前办公交付与编辑边界

资料空间跨会话分页读取同一 Store、同一主体的已登记交付。查询在分页前核根会话的创建主体及子会话的原 carrier 关系。会话移除覆盖下级来源，单文件目录移除按当前主体及精确交付记录持久化，原件、引用和会话交付沿现有保留规则。打开、导出和再次提交沿精确 Output target 及原会话权限。Native 缩略图只从当前目录查询已接纳的图片生成，先走原产物读流并核完整字节摘要，再由隔离解码器生成有界 PNG／WebP。新目录查询、连接或目录代次变化会使旧准入失效。 [Desktop owner](../../apps/desktop/docs/window-and-navigation.md#办公输出文件)

Native Office 单纯预览不创建编辑副本。上传与交付 PPT 首次保存时，Main 在用户通过系统「另存为」窗口选择的新路径排他创建工作副本。快捷键保存仅替换当前预览绑定且身份与摘要仍一致的副本，手动导出只写新文件，不回写私有原件或旧历史。本机路径打开的 .pptx 由桌面画布独立核验并保存到原路径。放映仅把当前页像素交给本次预览的临时观众窗口，备注留在隔离画布中，不创建演示文件。旧 `desktop-private/office-editor` 保留宿主私有不可变历史的读取路径，绑定原授权 target、revision 和 SHA。Main 校验历史索引、当前指针和副本摘要后读取确切版本，预览从该份 PPTX 渲染；缺失或损坏不可用原件替代。Windows 从原 attached Profile 派生固定只读命名空间与独立使用权，核真实 ACL 和原对象 HANDLE，不提供创建目录或新版本、写锁、flush 或修权限入口。旧副本发送仍经 InputFile 稳定 import 与工作副本流程。PPT 的 Inline AI 只发送当前可编辑数据，不提交文件引用或写入聊天。其他格式的局部请求引用原输出，Main 冻结选区与原 SHA，并核注册引用和独立提交正文后复用原 journal；不消费普通聊天草稿。独立可信 sandbox 输入 View 与不可信预览 DOM 分离，预览仅接 manifest 与固定 isolated-world 交互，两者均无 Native bridge；选区描述本身不是授权。平台证据归 [Desktop owner](../../apps/desktop/docs/window-and-navigation.md#办公输出文件)。

Shell 自动产物沿[输出 owner](../../packages/agent/src/business/output-collection.README.md)登记现有不可变 Artifact，文件身份独立于正文消息；绑定精确生产者与原 Run，不把交付清单注入模型上下文。Fork只继承可验证原引用，不复制执行中的收集权。用户保存先从原引用流式写临时文件，完整SHA/size核实后发布；中断、陈旧引用或校验失败不产生完成文件。

上传附件发起预览修改请求时，Main 从原消息已核实的附件版本读取字节，以新命令标识导入字节一致的工作输入。原附件、原输入记录和历史消息保留，工作副本使用现有权限与提交记录。回复路径的请求核对原文件摘要并发送路径引用，沿用会话对原路径的现有权限。

普通附件预览从原消息重新解析已保存版本或本机路径引用。原件流在私有临时文件校验完整摘要后才进入隔离预览，PDF 派生页可由配对服务按已保存引用在原会话权限内生成。文本翻页等后续读取沿原标签复核准入。 [桌面实现](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)

MP4 播放只为当前隔离预览登记准确的私有快照资源，播放器的范围请求无法传入文件路径或更换来源。读取前复核原标签资格，撤销、离开或关闭时取消正在传输的读取。GIF 播放只交付隔离进程生成的有界动图副本。

Native父会话展示子 Agent 导出时，只从原授权后台目录的 carrier／Run 链派生显示关系，不创建父 delivery、不改原 child Artifact 或读取 scope。Main把子文件读取准入绑定当前父选择、主体、Store、原 child Session／Run和准确target，不能以相同主体、名字、路径、结果邮件或缓存成员集合代替子树授权。目录更新与连接／选择变化撤销旧准入；保存、预览、整理重试和明确输入导入分别核原来源，不把只读展示等同于执行权限。实现及受控验证归[Desktop产物来源](../../apps/desktop/docs/window-and-navigation.md#子-agent-文件归属与父会话呈现)。

助手正文链接经[同轮路径核验](../../apps/desktop/docs/conversation.md#原消息文件路径与常规摘要)唯一命中交付文件时，与文件卡共用准确的 `OutputFileTarget`。暂存路径摘要仅用于匹配，不能授权读取私有目录。交付文件的默认打开和定位优先使用当前主会话核实的最新工作区原件，外部编辑作用于原件。历史版本、无法核实来源的交付、上传附件及终端交接继续使用按原授权来源导出的下载目录独立副本。SVG 通过离线预览读取已核实原件或归档。预览或外部应用均不接收 Artifact 私有存储路径。另存仍使用宿主选定的目的地。见 [Desktop 预览工具栏](../../apps/desktop/docs/preview-and-plugins.md#预览工具栏与修改请求)。

继续修改必须经合法 input import 与[工作副本端口](../../packages/agent/src/tools/input-working-files.ts)，持久映射绑定原 command/import，命令受理后不覆盖用户编辑；不能直接写历史Blob或把私有Blob目录加入普通Shell写范围。Preview只消费原不可变快照，外部HTML/脚本不进入主Renderer。桌面隔离、导航和缓存限制归[Desktop owner](../../apps/desktop/README.md)。这不改变既有私有模型正文的下载禁令或Artifact GC授权。

## 引用、完整性与回收

发布、打开和清理由 [Artifact 存储](../../packages/agent/src/artifacts/README.md)负责。限制私有目录和文件访问，不跟随不可信链接，不使用外部路径充当内部定位符。内容相同不授予跨主体或跨会话的读取权限；引用必须与原 Store、主体、会话、作用域及内容元数据相符。不可变发布与完整读回须能发现内容损坏。失败或取消不能伪造完整结果。

[模型正文](../../packages/agent/src/model-body/README.md)与公开附件分开核验。已确认操作的正文损坏时保留原执行事实，不能为补正文重放副作用。离线回收要核对原始记录、共享引用和仍须保留的恢复证据，不能仅因会话已隐藏或引用未在当前窗口出现就删除。见[Store](../../packages/agent/src/storage/README.md)。
