import { isValidElement, type ReactNode, useContext, useMemo, useState } from 'react';
import type { ExtraProps } from 'react-markdown';
import { useConversationReadActive } from '../conversation-activity';
import { CodeCopyEligibilityContext } from './clipboard';
import { Button } from './components/ui/button';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from './components/ui/code-block';
import { useTranslation } from './i18n';

import { StreamingCodeContext } from './incremental-markdown';
import { MarkdownDiagram } from './MarkdownDiagram';
import { highlightMarkdownCode } from './markdown-highlight';

/** Adapt only block code; inline code keeps the Markdown renderer's original semantics. */
export function MarkdownCodeBlock({ children, node }: { children?: ReactNode } & ExtraProps) {
  const localize = useTranslation('content');

  const streaming = useContext(StreamingCodeContext);
  const canCopy = useContext(CodeCopyEligibilityContext);
  const readActive = useConversationReadActive();
  const [sourceVisible, setSourceVisible] = useState(false);
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children))
    return <pre>{children}</pre>;
  const { className, children: code } = children.props;
  if (typeof code !== 'string') return <pre>{children}</pre>;
  const language = /(?:^|\s)language-([^\s]+)/.exec(className ?? '')?.[1];
  const diagram = language?.toLowerCase() === 'mermaid';
  return (
    <CodeBlock className="markdown-code-block">
      <CodeBlockHeader>
        <CodeBlockTitle>{language || localize('code')}</CodeBlockTitle>
        <CodeBlockActions>
          {diagram && (
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="markdown-source-toggle"
              aria-pressed={sourceVisible}
              aria-disabled={!readActive || undefined}
              onClick={() => {
                if (readActive) setSourceVisible((value) => !value);
              }}
            >
              {sourceVisible ? localize('diagram') : localize('source')}
            </Button>
          )}
          <CodeBlockCopyButton value={code} disabled={!canCopy} />
        </CodeBlockActions>
      </CodeBlockHeader>
      {diagram ? (
        <MarkdownDiagram
          code={code}
          complete={(node?.data as { closedFence?: boolean } | undefined)?.closedFence === true}
          sourceVisible={sourceVisible}
        />
      ) : (
        <CodeBlockContent
          codeClassName={className}
          aria-label={
            language ? localize('markdownCodeBlockCode', { 0: String(language) }) : localize('code')
          }
        >
          {streaming && (node?.data as { pendingCode?: boolean } | undefined)?.pendingCode ? (
            code
          ) : (
            <HighlightedCode code={code} language={language} />
          )}
        </CodeBlockContent>
      )}
    </CodeBlock>
  );
}

function HighlightedCode({ code, language }: { code: string; language?: string }) {
  return useMemo(() => highlightMarkdownCode(code, language?.toLowerCase()), [code, language]);
}
