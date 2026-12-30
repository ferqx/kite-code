import { Cancel01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { translate } from '@kite-ai/i18n';
import { type DialogLanguage, type Language, normalizeDialogLanguage } from '@kite-ai/i18n/locale';
import type { ComponentProps } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './components/ui/alert-dialog';
import { buttonVariants } from './components/ui/button';
import { ButtonSpinner } from './components/ui/spinner';
import { useLanguage } from './i18n';

type ConfirmationProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  onConfirm(): void;
  onSkipReminderChange?: (checked: boolean) => void;
  confirmDisabled?: boolean;
  confirmPending?: boolean;
  onCloseAutoFocus?: ComponentProps<typeof AlertDialogContent>['onCloseAutoFocus'];
};

export type ApplicationConfirmationDialogProps = ConfirmationProps & {
  language?: DialogLanguage;
} & (
    | { kind: 'full-permission'; language: DialogLanguage }
    | { kind: 'library-removal'; label: string }
    | { kind: 'storage-chats' | 'storage-trees' | 'storage-linked-tree'; labels: string[] }
    | { kind: 'archive-deletion'; label: string }
    | { kind: 'branch-discard'; label: string }
    | { kind: 'workspace-removal'; label: string }
    | { kind: 'provider-removal'; label: string; modelCount: number }
    | { kind: 'skill-uninstall'; label: string }
    | { kind: 'project-skill-removal'; label: string; folder: string }
  );

/** Fixed presentation only; the caller owns admission and all business actions. */
export function ApplicationConfirmationDialog(props: ApplicationConfirmationDialogProps) {
  const { open, onOpenChange, onConfirm, confirmDisabled, onCloseAutoFocus } = props;
  const { confirmPending } = props;
  const locale = useLanguage();
  const language = props.language ? normalizeDialogLanguage(props.language) : locale;
  const text = confirmationCopy(props, language);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !confirmPending && onOpenChange(next)}>
      <AlertDialogContent
        className={
          props.kind === 'library-removal' ? 'library-removal-dialog' : 'full-permission-dialog'
        }
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="full-permission-title">{text.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div>
              <p className="full-permission-intro">{text.description}</p>
              {props.kind === 'full-permission' && (
                <ul className="full-permission-risks">
                  {[
                    translate(language, 'permissions', 'fileRisk'),
                    translate(language, 'permissions', 'privacyRisk'),
                  ].map((risk) => (
                    <li key={risk}>{risk}</li>
                  ))}
                </ul>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {props.kind === 'storage-linked-tree' && props.onSkipReminderChange && (
            <label className="tree-delete-reminder">
              <input
                type="checkbox"
                onChange={(event) => props.onSkipReminderChange?.(event.currentTarget.checked)}
              />
              {translate(language, 'common', 'storageSkipReminder')}
            </label>
          )}
          <AlertDialogCancel disabled={confirmPending}>{text.cancel}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={confirmDisabled || confirmPending}
            aria-busy={confirmPending || undefined}
            onClick={(event) => {
              // A mutation owns dismissal until the request settles.
              if (confirmPending !== undefined) event.preventDefault();
              onConfirm();
            }}
          >
            <ButtonSpinner active={!!confirmPending} />
            {text.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
        {props.kind !== 'library-removal' && (
          <button
            type="button"
            data-slot="button"
            className={buttonVariants({ variant: 'ghost', size: 'icon', className: 'absolute' })}
            aria-label={translate(language, 'activity', 'close')}
            disabled={confirmPending}
            onClick={() => onOpenChange(false)}
          >
            <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
          </button>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function confirmationCopy(props: ApplicationConfirmationDialogProps, language: Language) {
  if (props.kind === 'full-permission')
    return {
      title: translate(language, 'permissions', 'fullTitle'),
      description: translate(language, 'permissions', 'fullDescription'),
      cancel: translate(language, 'permissions', 'cancel'),
      confirm: translate(language, 'permissions', 'fullConfirm'),
    };
  if (props.kind === 'storage-linked-tree')
    return {
      title: translate(language, 'common', 'storageConfirmLinkedTree'),
      description: (
        <>
          <span className="tree-delete-target">
            <bdi>{props.labels[0]}</bdi>
          </span>
          {translate(language, 'common', 'storageLinkedTreeWarning')}
        </>
      ),
      cancel: translate(language, 'permissions', 'cancel'),
      confirm: translate(language, 'native', 'delete'),
    };
  if ('labels' in props)
    return {
      title: translate(
        language,
        'common',
        props.kind === 'storage-chats' ? 'storageConfirmChats' : 'storageConfirmTrees',
      ),
      description: (
        <>
          <span
            style={{
              display: 'block',
              maxHeight: '28vh',
              overflow: 'auto',
              overflowWrap: 'anywhere',
            }}
          >
            {props.labels.map((label, index) => (
              <bdi key={String(index) + label} style={{ display: 'block' }}>
                {label}
              </bdi>
            ))}
          </span>
          {props.kind === 'storage-chats'
            ? translate(language, 'activity', 'theChatAndItsHistoryWillBe')
            : translate(language, 'common', 'storageTreeWarning')}
        </>
      ),
      cancel: translate(language, 'permissions', 'cancel'),
      confirm: translate(language, 'native', 'delete'),
    };
  const name = props.label;
  if (props.kind === 'library-removal') {
    const [before, after] = translate(language, 'native', 'deleteFromTheLibrary', {
      name: '{name}',
    }).split('{name}');
    return {
      title: translate(language, 'native', 'deleteFromLibrary'),
      description: (
        <>
          {before}
          <strong>
            <bdi>{name}</bdi>
          </strong>
          {after}
        </>
      ),
      cancel: translate(language, 'native', 'cancel'),
      confirm: translate(language, 'native', 'delete'),
    };
  }
  if (props.kind === 'archive-deletion')
    return {
      title: translate(language, 'permissions', 'delete', { name }),
      description: translate(language, 'activity', 'theChatAndItsHistoryWillBe'),
      cancel: translate(language, 'permissions', 'cancel'),
      confirm: translate(language, 'permissions', 'confirm'),
    };
  if (props.kind === 'branch-discard')
    return {
      title: translate(language, 'native', 'discardBranchTitle', { name }),
      description: translate(language, 'native', 'discardBranchDetail'),
      cancel: translate(language, 'native', 'cancel'),
      confirm: translate(language, 'native', 'discardBranchConfirm'),
    };
  if (props.kind === 'workspace-removal')
    return {
      title: translate(language, 'permissions', 'remove', { name }),
      description: translate(language, 'permissions', 'detail'),
      cancel: translate(language, 'permissions', 'keep'),
      confirm: translate(language, 'permissions', 'confirmRemove'),
    };
  const description =
    props.kind === 'project-skill-removal'
      ? translate(language, 'permissions', 'projectSkill', { folder: props.folder })
      : props.kind === 'skill-uninstall'
        ? translate(language, 'permissions', 'skill')
        : props.modelCount
          ? translate(language, 'permissions', 'models', { count: props.modelCount })
          : translate(language, 'permissions', 'provider');
  return {
    title: translate(language, 'permissions', 'delete', { name }),
    description,
    cancel: translate(language, 'permissions', 'cancel'),
    confirm: translate(
      language,
      'permissions',
      props.kind === 'provider-removal' ? 'confirmProvider' : 'confirm',
    ),
  };
}

/** Shared Web fallback for the permission-specific scope owner in Composer. */
export function FullPermissionConfirmationDialog(
  props: ConfirmationProps & { language: DialogLanguage },
) {
  return <ApplicationConfirmationDialog {...props} kind="full-permission" />;
}
