import type { WebMcpConfirmation } from '../browser-webmcp';
import { nativeText } from '../native-copy';

const dialogs = new WeakSet<Electron.BaseWindow>();

// Only the trusted host chooses the caption, the origin and the action.
// Never render a page-provided description, frame title or confirmation text.
export async function confirmPageCapability(
  dialog: Pick<Electron.Dialog, 'showMessageBox'>,
  owner: Electron.BaseWindow,
  action: 'enableWebMcp' | 'invokeWebMcp' | 'showTaskWindow',
  origin: string,
  signal: AbortSignal,
  tool?: WebMcpConfirmation,
) {
  const current = () =>
    !signal.aborted && !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized();
  if (
    !current() ||
    dialogs.has(owner) ||
    new URL(origin).origin !== origin ||
    (action === 'invokeWebMcp') !== !!tool ||
    (tool && tool.origin !== origin)
  )
    return false;
  const lines = [origin];
  if (tool) {
    lines.push(nativeText('siteToolName', { name: tool.name }));
    for (const [key, value] of Object.entries(tool.input))
      lines.push(key + ' = ' + JSON.stringify(value));
    lines.push(nativeText('siteToolWarning'));
  }
  const detail = lines.join('\n');
  if (detail.length > 1800) return false;
  dialogs.add(owner);
  try {
    const choice = await dialog.showMessageBox(owner, {
      type: tool ? 'warning' : 'question',
      message: nativeText(action),
      detail,
      buttons: [nativeText('cancel'), nativeText('allowPageOnce')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal,
    });
    return choice.response === 1 && current();
  } finally {
    dialogs.delete(owner);
  }
}
