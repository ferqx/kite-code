import type { TranslationKey } from '@kite-ai/i18n';
import { Button, Spinner } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';

type PreviewFailure = (
  | { key: TranslationKey<'content'>; displayIssue?: never }
  | {
      key?: never;
      displayIssue: 'previewRenderingFailedCloseAndReopen' | 'previewUnconfirmedReopenFile';
    }
) & { retry?: boolean; sourceUnavailable?: true };
export type FilePreviewState = 'loading' | 'ready' | PreviewFailure;

export function filePreviewFailure(error?: unknown): PreviewFailure {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? error.code
      : error instanceof Error
        ? error.message
        : undefined;
  if (typeof code === 'string' && code.startsWith('local_preview_'))
    return {
      key: 'fileOrAccessChangedCloseAndReopen',
      sourceUnavailable: true,
    };
  switch (code) {
    case 'output_file_not_found':
    case 'output_source_unavailable':
    case 'output_scope_unavailable':
    case 'output_source_observation_changed':
      return {
        key: 'cannotReadFileInformation',
        retry: true,
        sourceUnavailable: true,
      };
    case 'preview_format_unavailable':
      return { key: 'binaryPreviewUnsupported' };
    case 'native_image_display_format_unsupported':
      return { key: 'unsupportedImageEncodingOrStructure' };
    case 'preview_text_encoding_unavailable':
      return { key: 'unsupportedTextEncoding' };
    case 'preview_image_budget':
    case 'native_image_display_dimensions_exceeded':
    case 'native_image_display_source_too_large':
    case 'preview_file_source_budget':
    case 'preview_pdf_source_budget':
    case 'preview_office_archive_budget':
    case 'preview_office_source_budget':
      return { key: 'fileExceedsPreviewLimit' };
    case 'preview_office_archive_invalid':
      return { key: 'cannotReadFileStructure' };
    case 'pdf_font_invalid':
      return { key: 'unreadablePDFFontUseAVersionWith' };
    default:
      return { key: 'previewFailed', retry: true };
  }
}

export function NativeFilePreviewStatus({
  state,
  onRetry,
  onEditWholeFile,
}: {
  state: FilePreviewState;
  onRetry(): void;
  onEditWholeFile?(): void;
}) {
  const localize = useTranslation('content');
  const activity = useTranslation('activity');

  if (state === 'ready') return null;
  return (
    <div className="native-file-preview-state">
      {state === 'loading' ? (
        <Spinner aria-label={localize('loadingFilePreview')} size={20} />
      ) : (
        <div className="native-file-preview-error">
          <p role="status">
            {state.displayIssue ? activity(state.displayIssue) : localize(state.key)}
          </p>
          {state.retry && (
            <Button variant="secondary" size="sm" onClick={onRetry}>
              {localize('retry')}
            </Button>
          )}
          {onEditWholeFile && (
            <Button variant="secondary" size="sm" onClick={onEditWholeFile}>
              {localize('continueEditingEntireFile')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
