import { type DesktopApplicationId, isDesktopApplicationId } from './file-changes-bridge';

export const filePreviewCopyActions = ['vscode', 'default', 'terminal', 'wsl', 'reveal'] as const;
export type BuiltInFilePreviewAction = (typeof filePreviewCopyActions)[number];
export type FilePreviewCopyAction = BuiltInFilePreviewAction | DesktopApplicationId;
export type FilePreviewAction = FilePreviewCopyAction | 'github' | 'save';
export function isFilePreviewCopyAction(value: unknown): value is FilePreviewCopyAction {
  return isDesktopApplicationId(value) || filePreviewCopyActions.some((action) => action === value);
}

export type PreviewAssociatedApplication = {
  id: DesktopApplicationId;
  label: string;
  icon?: string;
};

const desktopDocumentExtensions = new Set([
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.rtf',
  '.pdf',
  '.txt',
  '.md',
  '.csv',
  '.tsv',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.avif',
  '.heic',
  '.mp3',
  '.wav',
  '.m4a',
  '.flac',
  '.ogg',
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
  '.zip',
]);

export function canOpenPreviewInDefaultApp(name: string) {
  const dot = name.lastIndexOf('.');
  return dot > 0 && desktopDocumentExtensions.has(name.slice(dot).toLowerCase());
}

const associatedSourceExtensions = new Set([
  '.c',
  '.cpp',
  '.cs',
  '.css',
  '.go',
  '.h',
  '.hpp',
  '.java',
  '.jsx',
  '.kt',
  '.mdx',
  '.rs',
  '.scss',
  '.swift',
  '.toml',
  '.ts',
  '.tsx',
]);

export function canOpenPreviewInAssociatedApp(name: string) {
  const dot = name.lastIndexOf('.');
  return (
    canOpenPreviewInDefaultApp(name) ||
    (dot > 0 && associatedSourceExtensions.has(name.slice(dot).toLowerCase()))
  );
}
