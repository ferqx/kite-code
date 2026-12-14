import {
  addPromptReference,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  inlineCapabilityText,
  joinPromptReferences,
  useTextCopy,
} from '@kite-ai/ui/desktop';
import { useState } from 'react';
import { StoreIcon } from './native-plugin-storefront';

export function SkillMenu({
  body,
  showFile,
}: {
  body?: string;
  showFile?(reveal: boolean): Promise<void>;
}) {
  const { copyMessage, copyState } = useTextCopy(body);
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
          aria-label="更多技能操作"
          disabled={pending || (!body && !showFile)}
        >
          <StoreIcon name={copyState === 'copied' ? 'Check' : 'More'} size={18} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {showFile && (
          <>
            <DropdownMenuItem onSelect={() => void show(false)}>打开</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void show(true)}>
              {/Mac/.test(navigator.platform) ? '在 Finder 中显示' : '在文件管理器中显示'}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem disabled={!body} onSelect={() => void copyMessage()}>
          复制 Markdown
        </DropdownMenuItem>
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
  const reference = { kind: 'skill', id: id ?? '', name } as const;
  const references = id && addPromptReference([], reference);
  return (
    onTry && (
      <Button
        className="skill-try"
        type="button"
        disabled={disabled || !references}
        onClick={() =>
          references &&
          onTry(joinPromptReferences(`${inlineCapabilityText(reference)} `, references))
        }
      >
        <StoreIcon name="Comments" size={16} />
        立即试用
      </Button>
    )
  );
}
