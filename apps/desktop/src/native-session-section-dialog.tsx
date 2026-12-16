import {
  Button,
  ButtonSpinner,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { useId, useRef, useState } from 'react';
import { useNativeErrorFeedback } from './native-error-feedback';
import { NativeToast } from './native-message';
import { isNativeSessionSectionName } from './native-session-sidebar-bridge';

export function NativeSessionSectionDialog({
  initialName,
  moveSession,
  available,
  onClose,
  onSave,
  returnFocus,
}: {
  initialName?: string;
  moveSession: boolean;
  available: boolean;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
  returnFocus: () => void;
}) {
  const [name, setName] = useState(initialName ?? '');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const feedback = useNativeErrorFeedback('session-section');
  const saving = useRef(false);
  const inputId = useId(),
    errorId = useId(),
    input = useRef<HTMLInputElement>(null);
  const rename = initialName !== undefined;
  return (
    <Dialog open onOpenChange={(open) => !open && !saving.current && onClose()}>
      <DialogContent
        layout="prompt"
        className="native-management-dialog"
        ref={setHost}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
          if (rename) input.current?.select();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <SettingsActionIcon name={rename ? 'edit' : 'plus'} />
            {rename ? '重命名分区' : '新建分区'}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {rename ? '修改分区名称。' : moveSession ? '创建分区并移入所选会话。' : '创建空分区。'}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving.current || !available) return;
            const next = name.trim();
            if (next === initialName) return;
            if (!isNativeSessionSectionName(next)) {
              setError(next ? '请输入有效的单行分区名称。' : '请输入分区名称。');
              input.current?.focus();
              return;
            }
            saving.current = true;
            setPending(true);
            setError('');
            feedback.report();
            try {
              await onSave(next);
              onClose();
            } catch (cause) {
              const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
              if (code === 'session_section_name_exists') {
                setError('已有同名分区。');
                input.current?.focus();
              } else {
                feedback.report(rename ? '保存分区名称失败，请重试。' : '创建分区失败，请重试。');
              }
            } finally {
              saving.current = false;
              setPending(false);
            }
          }}
        >
          <div className="grid gap-1.5">
            <label htmlFor={inputId}>分区名称</label>
            <Input
              id={inputId}
              ref={input}
              value={name}
              readOnly={pending}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setError('');
              }}
            />
            {error && (
              <p id={errorId} role="alert" className="text-destructive">
                {error}
              </p>
            )}
            {!available && (
              <p role="status">
                {moveSession ? '会话暂不可用，等待连接恢复。' : '暂时无法保存分区。'}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant="default"
              className="primary"
              disabled={pending || !available || name.trim() === initialName}
              aria-busy={pending || undefined}
            >
              <ButtonSpinner active={pending} />
              {rename ? '保存' : '创建分区'}
            </Button>
          </DialogFooter>
        </form>
        {host && (
          <NativeToast container={host} message={feedback.message} onDismiss={feedback.dismiss} />
        )}
      </DialogContent>
    </Dialog>
  );
}
