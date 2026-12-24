import {
  type InlineChanges,
  type InlineContext,
  type InlineResult,
  type InlineTurn,
  inlineContext,
  validateInlineResult,
} from '@kite-ai/trajectory';
import { referenceMode } from './inline-document';
import type { NativeOfficeRequestView } from './office-request-view';

export type InlineEditor = (
  context: InlineContext,
  instruction: string,
  signal: AbortSignal,
  turns: InlineTurn[],
  threadId: string,
  onCache: (input: number, cached: number) => void,
) => Promise<InlineResult>;

function editSummary(edits: InlineChanges, cn: boolean) {
  const fields = new Set<string>();
  for (const edit of edits) {
    if (edit.text) fields.add(cn ? '文字' : 'text');
    if (edit.rows) fields.add(cn ? '数据' : 'data');
    if (edit.chart) fields.add(cn ? '图表类型' : 'chart type');
    if (edit.format?.textGradient) fields.add(cn ? '文字渐变' : 'text gradient');
    if (edit.format?.fillGradient) fields.add(cn ? '形状渐变' : 'shape gradient');
    if (edit.options?.palette || edit.format?.color || edit.format?.fill)
      fields.add(cn ? '配色' : 'colors');
    if (edit.options?.grid !== undefined) fields.add(cn ? '网格线' : 'gridlines');
    if (edit.options?.labels !== undefined) fields.add(cn ? '标签' : 'labels');
    if (edit.options?.legend !== undefined) fields.add(cn ? '图例' : 'legend');
    if (
      edit.format &&
      Object.keys(edit.format).some(
        (k) => !['color', 'fill', 'textGradient', 'fillGradient'].includes(k),
      )
    )
      fields.add(cn ? '文字样式' : 'typography');
    if (edit.move) fields.add(cn ? '位置' : 'position');
  }
  const changes = [...fields].join(cn ? '、' : ', ');
  const count = edits.length;
  return cn
    ? `已更新${changes}${count > 1 ? ' · ' + count + ' 个对象' : ''}`
    : `Updated ${changes}${count > 1 ? ' · ' + count + ' objects' : ''}`;
}

function failureMessage(error: unknown, cn: boolean) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'inline_no_changes':
      return cn
        ? '没有需要应用的改动。可以指定要调整的文字、配色或布局。'
        : 'No changes to apply. Try specifying text, colors or layout.';
    case 'inline_invalid_result':
      return cn
        ? '模型返回的修改与选区不匹配，未应用。请重试。'
        : 'The result did not match the selection. Nothing was applied. Try again.';
    case 'inline_incomplete':
    case 'inline_output_limit':
      return cn
        ? '修改结果不完整，请减少选中对象后重试。'
        : 'The result was incomplete. Try selecting fewer objects.';
    case 'inline_timeout':
      return cn ? '修改超时，请重试。' : 'The edit timed out. Try again.';
    case 'inline_model_unavailable':
      return cn
        ? '当前模型不可用，请切换模型后重试。'
        : 'The selected model is unavailable. Choose another model.';
    case 'inline_permission_denied':
      return cn ? '当前会话没有使用该模型的权限。' : 'This session cannot use the selected model.';
    case 'inline_invalid_session':
    case 'native_selection_changed':
      return cn ? '会话已变化，请重新打开文件。' : 'The session changed. Reopen the file.';
    default:
      return undefined;
  }
}

// Only the separate trusted view can initiate a model request. The isolated
// document supplies a bounded selection and accepts a patch, never a command.
export async function runInlineEdit(o: {
  threadId: string;
  view: NativeOfficeRequestView;
  serial: number;
  instruction: string;
  signal: AbortSignal;
  edit?: InlineEditor;
  evaluate: <T>(code: string) => Promise<T>;
  current: () => boolean;
  cn: boolean;
}) {
  const { signal, cn } = o;
  let message = cn ? '本次请求未完成，请重试。' : 'The request did not complete. Try again.';
  const active = () => !signal.aborted && o.current();
  try {
    const snapshot = await o.evaluate<{ token: string; context: InlineContext } | undefined>(
      'globalThis.kiteDeck?.inlineSnapshot(' + JSON.stringify(referenceMode(o.instruction)) + ')',
    );
    if (!active()) return;
    // The document never owns conversational history, even across undo or a hot update.
    const parsed = inlineContext.safeParse({ ...snapshot?.context, previous: [] });
    if (!o.edit) {
      message = cn
        ? '当前编辑请求已失效，请重新选择对象后重试。'
        : 'Reselect the object and try again.';
      throw Error();
    }
    if (!snapshot || !parsed.success) {
      message = cn
        ? '请选择可编辑的对象，或缩小选区后重试。'
        : 'Select an editable object or a smaller selection.';
      throw Error();
    }
    const result = await o.edit(
      parsed.data,
      o.instruction,
      signal,
      o.view.inlineHistory(),
      o.threadId,
      (input, cached) => {
        if (active()) o.view.recordInlineCache(input, cached);
      },
    );
    message = cn
      ? '修改结果与选区不匹配，请重试。'
      : 'The result did not match the selection. Try again.';
    const response = validateInlineResult(parsed.data, result);
    if (!active()) return;
    // A stop must win even before Main's next poll. Commit only if the same
    // trusted input still owns this turn and has atomically disabled stopping.
    if (!(await o.view.claim(o.serial)) || !active()) return;
    let turn: InlineTurn;
    if (Array.isArray(response)) {
      message = cn
        ? '无法应用修改，请重新选择后重试。'
        : 'Could not apply changes. Select again and retry.';
      const applied = await o.evaluate<boolean>(
        'globalThis.kiteDeck?.applyInline(...' + JSON.stringify([snapshot.token, response]) + ')',
      );
      if (!applied) throw Error();
      turn = { kind: 'edit', instruction: o.instruction, message: editSummary(response, cn) };
    } else {
      turn = { ...response, instruction: o.instruction };
    }
    if (!active()) return;
    o.view.rememberInline(turn);
    await o.view.settle(o.serial, { status: 'accepted', message: turn.message });
  } catch (error) {
    message = failureMessage(error, cn) ?? message;
    if (active()) await o.view.settle(o.serial, { status: 'failed', message }).catch(() => {});
  }
}
