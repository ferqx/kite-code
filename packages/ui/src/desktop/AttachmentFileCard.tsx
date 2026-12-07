import { Cancel01Icon, File01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { Attachment, AttachmentMedia, AttachmentTitle } from './components/ui/attachment';
import { NativeButton } from './components/ui/button';
import { FileTypeIcon } from './FileTypeIcon';
import { outputFileFormat } from './output-file-format';
import { Button } from './ui';

interface AttachmentCardProps {
  name: string;
  media?: ReactNode;
  preview?: { label: string; open: () => void; disabled?: boolean; busy?: boolean };
  remove?: { label: string; action: () => void; disabled?: boolean };
  children?: ReactNode;
}

export function AttachmentCard({ name, media, preview, remove, children }: AttachmentCardProps) {
  const format = media === undefined ? outputFileFormat(name) : undefined;
  return (
    <Attachment orientation="vertical" className="composer-attachment">
      <AttachmentMedia className="composer-attachment-preview">
        {preview ? (
          <NativeButton
            type="button"
            className="composer-attachment-preview composer-image-preview-trigger"
            aria-label={preview.label}
            aria-busy={preview.busy || undefined}
            disabled={preview.disabled}
            onClick={preview.open}
          >
            {media}
          </NativeButton>
        ) : media !== undefined ? (
          media
        ) : format?.documentIcon ? (
          <FileTypeIcon format={format} />
        ) : (
          <HugeiconsIcon icon={File01Icon} aria-hidden="true" />
        )}
      </AttachmentMedia>
      <AttachmentTitle className="composer-attachment-name" title={name}>
        {name}
      </AttachmentTitle>
      {children}
      {remove && (
        <Button
          className="composer-attachment-remove"
          variant="ghost"
          size="icon-xs"
          aria-label={remove.label}
          disabled={remove.disabled}
          onClick={remove.action}
        >
          <HugeiconsIcon icon={Cancel01Icon} />
        </Button>
      )}
    </Attachment>
  );
}

export function AttachmentFileCard({
  name,
  preview,
  children,
}: {
  name: string;
  preview?: AttachmentCardProps['preview'];
  children?: ReactNode;
}) {
  return (
    <AttachmentCard name={name}>
      {preview && (
        <NativeButton
          type="button"
          className="composer-file-preview-trigger"
          aria-label={preview.label}
          aria-busy={preview.busy || undefined}
          disabled={preview.disabled}
          onClick={preview.open}
        />
      )}
      {children}
    </AttachmentCard>
  );
}
