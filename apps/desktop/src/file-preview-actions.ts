export const filePreviewCopyActions = ['vscode', 'default', 'terminal', 'wsl', 'reveal'] as const;
export type FilePreviewCopyAction = (typeof filePreviewCopyActions)[number];
export type FilePreviewAction = FilePreviewCopyAction | 'github' | 'save';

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
