import type { TrajectoryDiagnostic, TrajectoryEvent } from '@kite-ai/trajectory';

const stages: Record<TrajectoryDiagnostic['stage'], string> = {
  authorization: '授权',
  dispatch: '派发',
  target: '定位窗口或控件',
  observe: '读取界面',
  validate: '检查目标状态',
  input: '输入正文',
  save: '请求保存',
  verify: '核对结果',
  execute: '执行',
};
const reasons: Partial<Record<NonNullable<TrajectoryDiagnostic['reason']>, string>> = {
  interface_changed: '界面与上次观察不一致。仅凭此记录无法确认是谁修改了界面。',
  user_active: '目标应用在前台，已停止后台文稿操作。',
  snapshot_required: '缺少有效的窗口状态，需重新观察。',
  file_identity_changed: '文件身份、属性或内容与打开前不一致。',
  file_metadata_changed: '文件元数据变化未通过核验。',
  editor_content_changed: '编辑器回读正文与预期不符。',
  document_changed: '文稿状态发生变化。',
  document_mismatch: '窗口对应的文稿路径与目标不一致。',
  permission_denied: '权限检查未通过，命令未派发。',
  policy_denied: '后台交互策略拒绝了本次操作。',
  window_close_denied: '普通点击不能关闭应用窗口。',
  window_not_found: '未找到目标窗口。',
  ambiguous_target: '存在多个符合条件的目标。',
  control_not_found: '未找到控件。',
  stale_reference: '控件引用已失效。',
  not_running: '目标应用未运行。',
  unsupported_operation: '平台不支持本次操作。',
  action_failed: '辅助功能操作未完成。',
  timeout: '桌面操作超时，结果可能尚未确认。',
  invalid_receipt: '未收到有效的桌面操作回执。',
  saved_content_mismatch: '磁盘正文与编辑器不一致，未确认保存。',
  invalid_arguments: '程序未接受命令参数。',
  native_save_unconfirmed: '尚未确认原生保存成功。',
  save_menu_unavailable: '保存菜单不可用。',
  missing_output: '未取得完整的操作回执。',
};
export function ExecutionDiagnostic({ event }: { event?: TrajectoryEvent }) {
  if (event?.kind !== 'job' || !event.attributes.diagnostic) return null;
  const d = event.attributes.diagnostic;
  const authorization = {
    reused: '复用已有授权',
    reviewed: '经过审核',
    direct: '已授权',
    unknown: '未记录',
  }[d.authorization];
  return (
    <details key={event.eventId}>
      <summary>
        执行诊断 · {stages[d.stage]}
        {d.reason ? ' · ' + d.reason : ''}
      </summary>
      {d.reason && reasons[d.reason] && <p>{reasons[d.reason]}</p>}
      <dl className="trajectory-metadata">
        <dt>操作</dt>
        <dd>
          {d.adapter === 'desktop' ? '桌面应用' : 'Shell'} {d.action}
        </dd>
        <dt>授权</dt>
        <dd>
          {authorization} {d.mode}
        </dd>
        {d.accessibility && (
          <>
            <dt>辅助功能</dt>
            <dd>{{ granted: '已允许', denied: '未允许', unknown: '未知' }[d.accessibility]}</dd>
          </>
        )}
        {d.windows !== undefined && (
          <>
            <dt>候选窗口</dt>
            <dd>{d.windows}</dd>
          </>
        )}
        {d.buttons !== undefined && (
          <>
            <dt>返回的按钮</dt>
            <dd>{d.buttons}</dd>
          </>
        )}
        {d.fields !== undefined && (
          <>
            <dt>输入框</dt>
            <dd>{d.fields}</dd>
          </>
        )}
        {d.attempted !== undefined && (
          <>
            <dt>动作</dt>
            <dd>{d.attempted ? '已尝试，可能产生效果' : '未执行'}</dd>
          </>
        )}
        {d.operation && (
          <>
            <dt>底层操作</dt>
            <dd>{d.operation}</dd>
          </>
        )}
        {d.retry && (
          <>
            <dt>重试提示</dt>
            <dd>{{ safe: '重新观察后可重试', unsafe: '不可重试', unknown: '未确认' }[d.retry]}</dd>
          </>
        )}
        {d.delivery && (
          <>
            <dt>交付</dt>
            <dd>{d.delivery}</dd>
          </>
        )}
        {d.verification && (
          <>
            <dt>验证</dt>
            <dd>
              {
                {
                  disk_verified: '磁盘正文与编辑器一致',
                  editor_readback: '已核对编辑器正文，文件内容须另行回读',
                  save_requested: '已请求保存，尚未核对文件',
                  unconfirmed: '未确认',
                }[d.verification]
              }
            </dd>
          </>
        )}
        {d.exitCode !== undefined && (
          <>
            <dt>退出码</dt>
            <dd>{d.exitCode}</dd>
          </>
        )}
        <dt>执行环境</dt>
        <dd>
          {d.platform} {d.arch}
          {d.kernelMajor !== undefined ? ' · 内核 ' + d.kernelMajor : ''}
        </dd>
      </dl>
    </details>
  );
}
