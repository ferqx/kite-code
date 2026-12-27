import { nativeText } from './native-copy';
import type { DocumentEdit } from './office-document-edit';
import { control, element } from './pptx-controls';

type Change = DocumentEdit & { render(value: string): void };
type Entry = {
  path: string;
  label: string;
  value: string;
  anchor?: Element;
  render(value: string): void;
};

/** A document remains bound to the original preview until explicitly reopened.
 * Keep the change list relative to that source, even after repeated saves. */
export function installDocumentEditor(root: HTMLElement, onChange: () => void) {
  if (root.dataset.documentEditor !== 'true') return;
  const changes = new Map<string, Change>();
  let saved = new Map<string, Change>();
  let current: Entry | undefined;
  let busy = false;
  let original = root.dataset.saveOriginal === 'true';
  let copyName = '';
  let savingAs = false;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let send: ((request: string) => void) | undefined;
  let status = '';
  let error = '';
  const panel = element(document.body, 'div', 'kite-office-chrome kite-document-tools');
  const notice = element(panel, 'span');
  notice.setAttribute('role', 'status');
  const dialog = element(document.body, 'dialog', 'kite-office-chrome kite-document-edit');
  const input = control<HTMLTextAreaElement>(dialog, 'dataField');
  input.rows = 3;
  input.maxLength = 32767;
  const issue = element(dialog, 'div');
  issue.setAttribute('role', 'alert');
  const actions = element(dialog, 'div');
  const button = (
    parent: HTMLElement,
    name: string,
    label: string,
    action: () => void,
    primary = false,
  ) => {
    const node = control<HTMLButtonElement>(parent, primary ? 'pin-save' : 'pin-cancel');
    node.type = 'button';
    node.dataset.action = name;
    node.textContent = label;
    node.onclick = (event) => {
      if (event.isTrusted && !busy) action();
    };
    return node;
  };
  const save = button(
    panel,
    'save-document',
    nativeText('saveDocument'),
    () => persist(false),
    true,
  );
  const saveAs = button(panel, 'save-document-as', nativeText('saveDocumentAs'), () =>
    persist(true),
  );
  const undo = button(panel, 'undo-document', nativeText('undo'), restore);
  undo.title = nativeText('revertDocumentEdits');
  button(actions, 'cancel-document', nativeText('cancel'), close);
  button(actions, 'apply-document', nativeText('applyDocumentChange'), apply, true);
  const style = element(document.head, 'style');
  style.textContent = `
    .kite-document-edit,.kite-document-tools{background:var(--office-card);color:var(--office-foreground);border:1px solid var(--office-border);border-radius:10px;padding:10px;box-sizing:border-box;box-shadow:0 4px 18px #0002}
    .kite-document-tools{position:fixed;z-index:2147483647;top:8px;right:8px;max-width:calc(100vw - 16px);display:flex;gap:6px;align-items:center;flex-wrap:wrap;justify-content:end}
    .kite-document-tools>span{max-width:100%;overflow-wrap:anywhere}
    .kite-document-tools{top:auto;bottom:8px}
    body:has(.xlsx-tabs) .kite-document-tools{bottom:48px}
    .kite-document-tools[hidden],.kite-document-tools [hidden]{display:none}
    .kite-document-edit{max-width:calc(100vw - 16px);width:420px;max-height:calc(100vh - 16px);inset:auto;margin:0}
    .kite-document-edit::backdrop{background:#0002}
    .kite-document-edit textarea{font:14px/1.5 var(--office-font);color:inherit;background:var(--office-composer);border:1px solid var(--office-border);width:100%;box-sizing:border-box;resize:vertical}
    .kite-document-edit>div:last-child{display:flex;gap:6px;justify-content:flex-end;margin-top:10px}
    .kite-document-edit [role=alert],.kite-document-tools [role=alert]{color:light-dark(#a93232,#ffaaaa)}
    .kite-document-tools button,.kite-document-edit button{font:13px var(--office-font);color:var(--office-foreground);background:var(--office-composer);border:none;padding:6px 10px;border-radius:6px}
    .kite-document-tools button[data-action=save-document],.kite-document-edit button[data-action=apply-document]{background:var(--office-primary);color:var(--office-primary-foreground)}
    .kite-document-tools button:disabled{opacity:.5}
    .kite-document-tools button:hover:not(:disabled),.kite-document-edit button:hover{filter:brightness(.94)}
  `;
  const dirty = () =>
    changes.size !== saved.size ||
    [...changes].some(([path, change]) => saved.get(path)?.value !== change.value);
  const editing = () => !!current || changes.size > 0 || saved.size > 0 || busy;
  let lastDirty = false;
  const edited = Promise.withResolvers<void>();
  function update() {
    const changed = dirty() || (!!current && input.value !== current.value);
    if (changed !== lastDirty) {
      lastDirty = changed;
      if (changed) edited.resolve();
      window.parent.postMessage(changed ? 'kite:document-dirty' : 'kite:document-clean', '*');
    }
    const zoom = Number(document.documentElement.style.zoom) || 1;
    dialog.style.zoom = panel.style.zoom = String(1 / zoom);
    notice.setAttribute('role', error ? 'alert' : 'status');
    notice.textContent = busy
      ? nativeText('documentSaving')
      : error || (changed ? nativeText('documentUnsaved') : status);
    save.hidden = !changed || (!original && !copyName);
    save.title = original ? nativeText('saveDocumentOriginal') : copyName;
    saveAs.hidden = !changes.size && !changed;
    undo.hidden = !changed;
    save.disabled = saveAs.disabled = undo.disabled = busy;
    panel.hidden = !!current || (!changed && !error && !status);
    if (current?.anchor && dialog.open) {
      const target = current.anchor.getBoundingClientRect();
      const { width, height } = dialog.getBoundingClientRect();
      const below = target.bottom + 8;
      const top = below + height < innerHeight ? below : target.top - height - 8;
      dialog.style.left = Math.max(8, Math.min(innerWidth - width - 8, target.left)) + 'px';
      dialog.style.top = Math.max(8, Math.min(innerHeight - height - 8, top)) + 'px';
    }
  }
  function close() {
    current = undefined;
    dialog.close();
    update();
  }
  function apply() {
    if (!current) return;
    const { path, value: prior } = current;
    const render = changes.get(path)?.render ?? current.render;
    const value = input.value;
    if (value === prior) return close();
    if (/[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(value) || value.length > 32767) {
      issue.textContent = nativeText('documentInvalidValue');
      return;
    }
    const before = changes.get(path)?.before ?? prior;
    try {
      render(value);
    } catch {
      issue.textContent = nativeText('documentInvalidValue');
      return;
    }
    if (value === before) changes.delete(path);
    else changes.set(path, { path, before, value, render });
    error = '';
    status = '';
    close();
    onChange();
  }
  function restore() {
    for (const [path, change] of changes) if (!saved.has(path)) change.render(change.before);
    changes.clear();
    for (const [path, change] of saved) {
      change.render(change.value);
      changes.set(path, change);
    }
    error = '';
    status = '';
    update();
    onChange();
  }
  function persist(as: boolean) {
    if (busy) return;
    if (current) apply();
    if (current || (!as && !dirty())) return;
    if (!send) {
      error = nativeText('documentSaveFailed');
      return update();
    }
    const request = JSON.stringify(
      Array.from(changes.values(), ({ path, before, value }) => ({ path, before, value })),
    );
    if (request.length > 2_000_000 || changes.size > 512) {
      error = nativeText('documentUnsupported');
      return update();
    }
    busy = true;
    error = '';
    status = '';
    update();
    savingAs = as || (!original && !copyName);
    send((savingAs ? 'save-as:' : 'save:') + request);
    send = undefined;
  }
  const editor = {
    edited: edited.promise,
    canEditSelection: () => false,
    openSelection() {},
    get editing() {
      return editing();
    },
    get busy() {
      return busy;
    },
    get canOpen() {
      return !current && !busy;
    },
    get modified() {
      return changes.size > 0;
    },
    open(entry?: Entry) {
      if (busy || current) return;
      if (!entry || entry.value.length > 32767 || entry.path.length > 512) {
        error = nativeText('documentUnsupported');
        update();
        return;
      }
      current = entry;
      error = '';
      issue.textContent = '';
      dialog.setAttribute('aria-label', entry.label);
      input.setAttribute('aria-label', entry.label);
      input.value = entry.value;
      dialog.showModal();
      input.focus();
      input.select();
      update();
    },
    saveAs() {
      if (!editing()) return false;
      persist(true);
      return true;
    },
    waitForSave: () =>
      new Promise<string>((resolve) => {
        send = resolve;
      }),
    saved(result: string) {
      if (!busy) return;
      busy = false;
      if (result === 'saved' || result.startsWith('saved:')) {
        saved = new Map(changes);
        if (savingAs) original = false;
        if (result.startsWith('saved:')) copyName = result.slice(6);
        status = nativeText('documentSaved', { name: copyName });
        clearTimeout(statusTimer);
        statusTimer = setTimeout(() => {
          status = '';
          update();
        }, 3500);
      } else if (['source-changed', 'changed', 'source-unavailable'].includes(result)) {
        original = false;
        copyName = '';
        error = nativeText('documentChanged');
      } else if (result === 'exists') error = nativeText('documentFileExists');
      else if (result === 'unsupported') error = nativeText('documentUnsupported');
      else if (result !== 'cancel') error = nativeText('documentSaveFailed');
      update();
    },
  };
  input.oninput = () => {
    issue.textContent = '';
    update();
  };
  dialog.oncancel = (event) => {
    event.preventDefault();
    close();
  };
  window.addEventListener('resize', update);
  window.addEventListener(
    'keydown',
    (event) => {
      if (!event.isTrusted || event.isComposing || event.repeat) return;
      if (current && event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && editing()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        persist(event.shiftKey);
      } else if (current && event.target === input && event.key === 'Enter') {
        event.preventDefault();
        event.stopImmediatePropagation();
        apply();
      }
    },
    true,
  );
  update();
  Object.assign(globalThis, { kiteOfficeDraft: editor });
  return editor;
}
