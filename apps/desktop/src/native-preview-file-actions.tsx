import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  PillSelectTrigger,
} from '@kite-ai/ui/desktop';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import {
  type BuiltInFilePreviewAction,
  canOpenPreviewInDefaultApp,
  type FilePreviewAction,
  type PreviewAssociatedApplication,
} from './file-preview-actions';
import { NativePreviewActionItems } from './native-preview-action-items';
import type { PreviewMenuOption } from './native-preview-menu-bridge';

const labels: Record<BuiltInFilePreviewAction | 'github' | 'save', string> = {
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
  listApplications?(): Promise<PreviewAssociatedApplication[] | undefined>;
  onAction(action: FilePreviewAction): Promise<unknown>;
  onError?(message: string): void;
};

function previewSourceFailure(code: string | undefined) {
  switch (code) {
    case 'local_preview_changed':
    case 'local_preview_released':
    case 'local_preview_replaced':
    case 'file_editor_target_unavailable':
    case 'native_selection_changed':
      return '文件或访问权限已变化，请关闭预览后重新打开';
    default:
      return undefined;
  }
}

function actionFailure(action: FilePreviewAction, label: string, error: unknown) {
  const code = error instanceof Error ? error.message : undefined;
  const sourceFailure = previewSourceFailure(code);
  if (sourceFailure) return sourceFailure;
  switch (code) {
    case 'preview_github_unavailable':
      return '未找到此文件对应的 GitHub 版本，请检查仓库远程地址和跟踪分支';
    case 'output_open_in_app_unsupported':
      return '此格式无法直接交给默认应用，可使用「另存为」';
    case 'file_application_target_unsupported':
      return '所选应用无法直接打开此文件，可使用「另存为」';
    case 'output_open_in_app_failed':
      return '桌面应用未能打开文件，请检查系统默认应用';
    case 'preview_application_unavailable':
    case 'file_application_unavailable':
      if (action === 'wsl') return '无法打开 WSL，请确认已安装 WSL 并设置默认发行版';
      return `无法打开 ${label}，请检查应用是否已安装并可用`;
    case 'preview_save_original':
      return '另存为需要选择与原文件不同的位置';
    case 'preview_save_destination':
      return '无法保存到此位置，请选择普通文件路径';
  }
  if (action === 'save') return '另存失败，请重试';
  if (action === 'reveal') return '无法打开所在文件夹，请重试';
  if (action === 'github') return '无法在 GitHub 中打开文件，请重试';
  return `无法通过 ${label} 打开，请重试`;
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
  const pendingMenu = useRef<{ id: string; presented: boolean } | undefined>(undefined);
  const activeAction = useRef<FilePreviewAction | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingMenu, setLoadingMenu] = useState(false);
  const [menuOptions, setMenuOptions] = useState<PreviewMenuOption[]>([]);
  const overlay = window.kitePreviewMenu;
  const disabled = actions.disabled === true;
  const baseOptions: PreviewMenuOption[] = [
    ...(canOpenPreviewInDefaultApp(name) ? [{ value: 'default', label: labels.default }] : []),
    { value: 'terminal', label: labels.terminal },
    ...(/Windows/i.test(navigator.userAgent) ? [{ value: 'wsl', label: labels.wsl }] : []),
    { value: 'reveal', label: labels.reveal },
    ...(actions.original ? [{ value: 'github', label: labels.github }] : []),
    { value: 'save', label: labels.save },
  ];
  useLayoutEffect(() => {
    if (disabled) {
      setOpen(false);
      setLoadingMenu(false);
    }
    return () => {
      if (pendingMenu.current?.presented) overlay?.close(pendingMenu.current.id);
      pendingMenu.current = undefined;
    };
  }, [disabled]);
  const run = async (value: string, offered: readonly PreviewMenuOption[]) => {
    const option = offered.find((option) => option.value === value && !option.disabled);
    if (disabled || activeAction.current || !option) return;
    const action = value as FilePreviewAction;
    activeAction.current = action;
    setBusy(true);
    try {
      await actions.onAction(action);
    } catch (error) {
      if (anchor.current?.isConnected)
        actions.onError?.(actionFailure(action, option.label, error));
    } finally {
      activeAction.current = undefined;
      setBusy(false);
    }
  };
  const cancelLoading = () => {
    if (!pendingMenu.current || pendingMenu.current.presented) return;
    pendingMenu.current = undefined;
    setLoadingMenu(false);
  };
  const openMenu = async (keyboard: boolean) => {
    const button = anchor.current;
    if (!button || disabled || activeAction.current || pendingMenu.current) return;
    const pending = { id: crypto.randomUUID(), presented: false };
    pendingMenu.current = pending;
    let applications: PreviewAssociatedApplication[] | undefined;
    if (actions.listApplications) {
      setLoadingMenu(true);
      try {
        applications = await actions.listApplications();
      } catch (error) {
        if (pendingMenu.current === pending) {
          cancelLoading();
          const sourceFailure = previewSourceFailure(
            error instanceof Error ? error.message : undefined,
          );
          actions.onError?.(sourceFailure ?? '暂时无法读取可用应用，请重试');
        }
        return;
      }
    }
    if (pendingMenu.current !== pending || !button.isConnected) return;
    const options: PreviewMenuOption[] = [
      ...(applications?.map(({ id, label, icon }) => ({
        value: id,
        label,
        ...(icon ? { icon } : {}),
      })) ?? [{ value: 'vscode', label: labels.vscode }]),
      ...baseOptions,
    ];
    setLoadingMenu(false);
    setOpen(true);
    if (!overlay) {
      pendingMenu.current = undefined;
      setMenuOptions(options);
      return;
    }
    pending.presented = true;
    const { x, y, width, height } = button.getBoundingClientRect();
    const value = await overlay
      .open({
        id: pending.id,
        anchor: { x, y, width, height },
        label: '打开文件',
        keyboard,
        options,
      })
      .catch(() => null);
    if (pendingMenu.current !== pending) return;
    pendingMenu.current = undefined;
    setOpen(false);
    if (window.document.hasFocus()) button.focus({ preventScroll: true });
    if (value !== null) void run(value, options);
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
      aria-busy={busy || loadingMenu || undefined}
      title="打开文件"
      onBlur={overlay ? cancelLoading : undefined}
      onClick={overlay ? (event) => void openMenu(event.detail === 0) : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && pendingMenu.current && !pendingMenu.current.presented) {
          event.preventDefault();
          event.stopPropagation();
          cancelLoading();
        } else if (overlay && event.key === 'ArrowDown') {
          event.preventDefault();
          void openMenu(true);
        }
      }}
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
            if (next) void openMenu(false);
            else {
              cancelLoading();
              setOpen(false);
            }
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
            <NativePreviewActionItems
              options={menuOptions}
              onSelect={(action) => void run(action, menuOptions)}
            />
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
          onClick={() => void run('save', baseOptions)}
        >
          {quickSave}
        </Button>
      )}
    </>
  );
}
