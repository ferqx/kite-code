import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  PillSelectTrigger,
} from '@kite-ai/ui/desktop';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { canOpenPreviewInDefaultApp, type FilePreviewAction } from './file-preview-actions';
import { NativePreviewActionItems } from './native-preview-action-items';
import type { PreviewMenuOption } from './native-preview-menu-bridge';

const labels: Record<FilePreviewAction, string> = {
  vscode: 'VS Code',
  default: '系统默认应用',
  terminal: '终端',
  wsl: 'WSL',
  reveal: '打开所在文件夹',
  github: '在 GitHub 中打开',
  save: '另存为…',
};

export type NativePreviewActions = {
  original?: boolean;
  disabled?: boolean;
  onAction(action: FilePreviewAction): Promise<unknown>;
  onError?(message: string): void;
};

function actionFailure(action: FilePreviewAction, error: unknown) {
  const code = error instanceof Error ? error.message : undefined;
  switch (code) {
    case 'local_preview_changed':
    case 'local_preview_released':
    case 'local_preview_replaced':
    case 'file_editor_target_unavailable':
    case 'native_selection_changed':
      return '文件或访问权限已变化，请关闭预览后重新打开';
    case 'preview_github_unavailable':
      return '未找到此文件对应的 GitHub 版本，请检查仓库远程地址和跟踪分支';
    case 'output_open_in_app_unsupported':
      return '此格式无法直接交给默认应用，可使用「另存为」';
    case 'output_open_in_app_failed':
      return '桌面应用未能打开文件，请检查系统默认应用';
    case 'preview_application_unavailable':
      if (action === 'wsl') return '无法打开 WSL，请确认已安装 WSL 并设置默认发行版';
      return `无法打开 ${labels[action]}，请检查应用是否已安装并可用`;
    case 'preview_save_original':
      return '另存为需要选择与原文件不同的位置';
    case 'preview_save_destination':
      return '无法保存到此位置，请选择普通文件路径';
  }
  if (action === 'save') return '另存失败，请重试';
  if (action === 'reveal') return '无法打开所在文件夹，请重试';
  if (action === 'github') return '无法在 GitHub 中打开文件，请重试';
  return `无法通过 ${labels[action]} 打开，请重试`;
}

export function NativePreviewFileActions({
  name,
  actions,
  quickSave,
}: {
  name: string;
  actions: NativePreviewActions;
  quickSave?: ReactNode;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const pendingMenu = useRef<string | undefined>(undefined);
  const activeAction = useRef<FilePreviewAction | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const overlay = window.kitePreviewMenu;
  const disabled = actions.disabled === true;
  const options: PreviewMenuOption[] = [
    { value: 'vscode', label: labels.vscode },
    ...(canOpenPreviewInDefaultApp(name) ? [{ value: 'default', label: labels.default }] : []),
    { value: 'terminal', label: labels.terminal },
    ...(/Windows/i.test(navigator.userAgent) ? [{ value: 'wsl', label: labels.wsl }] : []),
    { value: 'reveal', label: labels.reveal },
    ...(actions.original ? [{ value: 'github', label: labels.github }] : []),
    { value: 'save', label: labels.save },
  ];
  useLayoutEffect(() => {
    if (disabled) setOpen(false);
    return () => {
      if (pendingMenu.current) overlay?.close(pendingMenu.current);
      pendingMenu.current = undefined;
    };
  }, [disabled]);
  const run = async (value: string) => {
    if (
      disabled ||
      activeAction.current ||
      !options.some(({ value: offered }) => offered === value)
    )
      return;
    const action = value as FilePreviewAction;
    activeAction.current = action;
    setBusy(true);
    try {
      await actions.onAction(action);
    } catch (error) {
      if (anchor.current?.isConnected) actions.onError?.(actionFailure(action, error));
    } finally {
      activeAction.current = undefined;
      setBusy(false);
    }
  };
  const openOverlay = (keyboard: boolean) => {
    const button = anchor.current;
    if (!overlay || !button || disabled || activeAction.current || pendingMenu.current) return;
    const id = crypto.randomUUID();
    const { x, y, width, height } = button.getBoundingClientRect();
    pendingMenu.current = id;
    setOpen(true);
    void overlay
      .open({ id, anchor: { x, y, width, height }, label: '打开文件', keyboard, options })
      .catch(() => null)
      .then((value) => {
        if (pendingMenu.current !== id) return;
        pendingMenu.current = undefined;
        setOpen(false);
        if (window.document.hasFocus()) button.focus({ preventScroll: true });
        if (value !== null) void run(value);
      });
  };
  const trigger = (
    <PillSelectTrigger
      ref={anchor}
      size="sm"
      variant="outline"
      className="native-preview-open-trigger aria-disabled:opacity-50"
      aria-label="打开文件"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-disabled={disabled || busy}
      aria-busy={busy || undefined}
      title="打开文件"
      onClick={overlay ? (event) => openOverlay(event.detail === 0) : undefined}
      onKeyDown={
        overlay
          ? (event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                openOverlay(true);
              }
            }
          : undefined
      }
    >
      打开
    </PillSelectTrigger>
  );
  return (
    <>
      {overlay ? (
        trigger
      ) : (
        <DropdownMenu
          open={open}
          onOpenChange={(next) => {
            if (!next || (!disabled && !activeAction.current)) setOpen(next);
          }}
        >
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="native-preview-open-menu"
            aria-label="打开文件"
            onKeyDown={(event) => {
              if (event.key === 'Tab') setOpen(false);
            }}
          >
            <NativePreviewActionItems options={options} onSelect={(action) => void run(action)} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {quickSave && (
        <Button
          size="icon"
          variant="outline"
          className="rounded-full aria-disabled:opacity-50"
          aria-label="另存为"
          aria-disabled={disabled || busy}
          title="另存为"
          onClick={() => void run('save')}
        >
          {quickSave}
        </Button>
      )}
    </>
  );
}
