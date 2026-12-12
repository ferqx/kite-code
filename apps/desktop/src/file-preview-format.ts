import {
  officeKindFromMediaType,
  pdfPreviewMediaType,
  svgPreviewMediaType,
} from '@kite-ai/trajectory';

export function previewOfficeKind(name: string, mediaType = '') {
  const known = officeKindFromMediaType(mediaType);
  if (known) return known;
  if (mediaType === pdfPreviewMediaType) return 'pdf';
  if (mediaType && mediaType !== 'application/octet-stream') return undefined;
  if (/\.docx$/i.test(name)) return 'word';
  if (/\.xlsx$/i.test(name)) return 'excel';
  if (/\.pptx$/i.test(name)) return 'powerpoint';
  if (/\.pdf$/i.test(name)) return 'pdf';
  return undefined;
}

/** Classification selects a presentation, never grants access to the underlying file. */
export function filePreviewFormat(name: string, mediaType = '') {
  const extension = /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase();
  const office = previewOfficeKind(name, mediaType);
  if (office) return office === 'pdf' ? 'pdf' : 'office';
  if (
    mediaType === svgPreviewMediaType ||
    /^image\/(png|jpeg|webp|gif|avif|bmp|heic|heif)$/.test(mediaType)
  )
    return 'image';
  if (mediaType === 'text/markdown') return 'markdown';
  if (mediaType === 'application/json') return 'code';
  if (!mediaType || mediaType === 'application/octet-stream') {
    if (
      extension &&
      ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'heic', 'heif', 'svg'].includes(
        extension,
      )
    )
      return 'image';
    if (extension && ['md', 'markdown'].includes(extension)) return 'markdown';
  }
  if (
    extension &&
    [
      'ts',
      'tsx',
      'js',
      'jsx',
      'mjs',
      'cjs',
      'py',
      'rs',
      'go',
      'java',
      'c',
      'h',
      'cpp',
      'hpp',
      'cs',
      'swift',
      'kt',
      'sh',
      'bash',
      'zsh',
      'ps1',
      'bat',
      'cmd',
      'html',
      'htm',
      'css',
      'scss',
      'vue',
      'svelte',
      'sql',
      'json',
      'yaml',
      'yml',
      'toml',
      'xml',
    ].includes(extension)
  )
    return 'code';
  if (extension && ['txt', 'log', 'csv', 'tsv'].includes(extension)) return 'text';
  if (mediaType.startsWith('text/')) return 'text';
  return 'unknown';
}
