import {
  addPromptReference,
  Button,
  ButtonSpinner,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  inlineCapabilityText,
  joinPromptReferences,
  useTextCopy,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { type Ref, useRef, useState } from 'react';
import { StoreIcon } from './native-plugin-storefront';

export function SkillMenu({
  body,
  showFile,
  remove,
  triggerRef,
}: {
  body?: string;
  triggerRef?: Ref<HTMLButtonElement>;
  remove?: { busy?: boolean; disabled?: boolean; confirm(): void };
  showFile?(reveal: boolean): Promise<void>;
}) {
  const settingsCopy = useTranslation('settings');

  const { copyMessage, copyState } = useTextCopy(body);
  const confirming = useRef(false);
  const [pending, setPending] = useState(false);
  async function show(reveal: boolean) {
    if (pending) return;
    setPending(true);
    try {
      await showFile?.(reveal);
    } finally {
      setPending(false);
    }
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          ref={triggerRef}
          aria-busy={remove?.busy || undefined}
          aria-label={settingsCopy('moreSkillActions')}
          disabled={pending || remove?.busy || (!body && !showFile && !remove)}
        >
          {remove?.busy ? (
            <ButtonSpinner active />
          ) : (
            <StoreIcon name={copyState === 'copied' ? 'Check' : 'More'} size={18} />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (confirming.current) {
            event.preventDefault();
            confirming.current = false;
          }
        }}
      >
        {showFile && (
          <>
            <DropdownMenuItem onSelect={() => void show(false)}>
              {settingsCopy('open')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void show(true)}>
              {/Mac/.test(navigator.platform)
                ? settingsCopy('showInFinder')
                : settingsCopy('showInFileManager')}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem disabled={!body} onSelect={() => void copyMessage()}>
          {settingsCopy('copyMarkdown')}
        </DropdownMenuItem>
        {remove && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive"
              disabled={remove.disabled}
              onSelect={() => {
                confirming.current = true;
                remove.confirm();
              }}
            >
              {settingsCopy('delete')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TrySkill({
  id,
  name,
  disabled,
  onTry,
}: {
  id?: string;
  name: string;
  disabled: boolean;
  onTry?(draft: string): void;
}) {
  const settingsCopy = useTranslation('settings');

  const reference = { kind: 'skill', id: id ?? '', name } as const;
  const references = id && addPromptReference([], reference);
  return (
    onTry && (
      <Button
        type="button"
        variant="default"
        className="primary ms-auto"
        disabled={disabled || !references}
        onClick={() =>
          references &&
          onTry(joinPromptReferences(`${inlineCapabilityText(reference)} `, references))
        }
      >
        <StoreIcon name="NewChat" size={16} />
        {settingsCopy('tryNow')}
      </Button>
    )
  );
}
