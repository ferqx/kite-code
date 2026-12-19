import type { VisualParams, VisualRevision } from '@kite-ai/client/visualize';
import {
  CheckIcon,
  CopySimpleIcon,
  DownloadSimpleIcon,
  FileCsvIcon,
  FileHtmlIcon,
} from '@phosphor-icons/react';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu';
import { useTranslation } from '../i18n';

import { visualBitmap } from './bitmap';
import { exportData } from './export';
import { exportVisual, standaloneVisual } from './frame';

export type VisualImageWriter = (width: number, height: number, bgra: Uint8Array) => Promise<void>;

export function ExportMenu({
  row,
  params,
  point,
  label,
  disabled,
  open,
  toggle,
  container,
  writeImage,
  fail,
}: {
  row: VisualRevision;
  params: VisualParams;
  point: number | null;
  label: string;
  disabled: boolean;
  open: boolean;
  toggle: (value: boolean) => void;
  container?: HTMLDialogElement | null;
  writeImage?: VisualImageWriter;
  fail: (message: string) => void;
}) {
  const localize = useTranslation('content');

  const trigger = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied'>('idle');
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => {
    setStatus('idle');
    return () => {
      attempt.current++;
      clearTimeout(timer.current);
    };
  }, []);

  async function copy() {
    const frame = trigger.current?.closest('.kv-pane')?.querySelector('iframe');
    if (!frame || !writeImage || status === 'copying') return;
    const id = ++attempt.current;
    const active = () => id === attempt.current && frame.isConnected;
    clearTimeout(timer.current);
    fail('');
    setStatus('copying');
    try {
      const { width, height, bgra } = await visualBitmap(
        standaloneVisual(row, params, point),
        frame,
      );
      if (!active()) return;
      await writeImage(width, height, bgra);
      if (!active()) return;
      setStatus('copied');
      timer.current = setTimeout(() => setStatus('idle'), 2000);
    } catch {
      if (!active()) return;
      setStatus('idle');
      fail(localize('copyFailedRetry'));
    }
  }

  const Icon = status === 'copied' ? CheckIcon : DownloadSimpleIcon;
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={toggle}>
      <DropdownMenuTrigger
        ref={trigger}
        className="kv-tool"
        aria-label={label}
        title={status === 'copied' ? localize('imageCopied') : label}
        aria-busy={status === 'copying' || undefined}
        disabled={disabled}
      >
        <Icon size={17} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label={localize('exportCurrentVersion')}
        container={container}
      >
        <DropdownMenuItem
          disabled={!writeImage || status === 'copying'}
          onSelect={() => void copy()}
        >
          <CopySimpleIcon aria-hidden="true" />
          <span>{localize('copyImage')}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            fail('');
            void exportVisual(row, params, point).catch(() => fail(localize('exportFailedRetry')));
          }}
        >
          <FileHtmlIcon aria-hidden="true" />
          <span>{localize('interactiveHTML')}</span>
        </DropdownMenuItem>
        {row.template === 'chart' && (
          <DropdownMenuItem
            onSelect={() => {
              fail('');
              try {
                exportData(row, String(params.unit));
              } catch {
                fail(localize('dataExportFailedRetry'));
              }
            }}
          >
            <FileCsvIcon aria-hidden="true" />
            <span>{localize('chartDataCSV')}</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
