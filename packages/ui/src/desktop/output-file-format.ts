import { displayText } from './i18n';

export type OutputFileKind =
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'pdf'
  | 'image'
  | 'markdown'
  | 'text'
  | 'code'
  | 'archive'
  | 'audio'
  | 'video'
  | 'unknown';

export type OutputFileFormat = {
  kind: OutputFileKind;
  label: string;
  documentIcon?:
    | 'word'
    | 'excel'
    | 'powerpoint'
    | 'access'
    | 'outlook'
    | 'onenote'
    | 'visio'
    | 'project'
    | 'publisher'
    | 'loop'
    | 'whiteboard'
    | 'infopath'
    | 'clipchamp'
    | 'sharepoint'
    | 'pdf';
};
type KnownFormat = OutputFileFormat & {
  extensions: readonly string[];
  mediaTypes?: readonly string[];
};

const formats: readonly KnownFormat[] = [
  {
    kind: 'document',
    get label() {
      return displayText('content', 'wordDocument');
    },
    documentIcon: 'word',
    extensions: ['doc', 'docx', 'docm', 'dotx', 'dotm'],
    mediaTypes: [
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
  },
  {
    kind: 'spreadsheet',
    get label() {
      return displayText('content', 'excelWorkbook');
    },
    documentIcon: 'excel',
    extensions: ['xls', 'xlsx', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm'],
    mediaTypes: [
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
  },
  {
    kind: 'presentation',
    get label() {
      return displayText('content', 'powerpointPresentation');
    },
    documentIcon: 'powerpoint',
    extensions: ['ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'ppsm', 'potx', 'potm'],
    mediaTypes: [
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'accessDatabase');
    },
    documentIcon: 'access',
    extensions: ['accdb', 'accde', 'accdt', 'accdr', 'mdb', 'mde'],
    mediaTypes: ['application/msaccess', 'application/x-msaccess'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'outlookFile');
    },
    documentIcon: 'outlook',
    extensions: ['msg', 'oft', 'pst', 'ost', 'olm'],
    mediaTypes: ['application/vnd.ms-outlook'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'onenoteNote');
    },
    documentIcon: 'onenote',
    extensions: ['one', 'onepkg', 'onetoc', 'onetoc2'],
    mediaTypes: ['application/onenote'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'visioFile');
    },
    documentIcon: 'visio',
    extensions: ['vsd', 'vsdx', 'vsdm', 'vdx', 'vdw', 'vss', 'vssx', 'vssm', 'vst', 'vstx', 'vstm'],
    mediaTypes: ['application/vnd.visio', 'application/vnd.ms-visio.drawing'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'projectPlan');
    },
    documentIcon: 'project',
    extensions: ['mpp', 'mpt'],
    mediaTypes: ['application/vnd.ms-project'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'publisherPublication');
    },
    documentIcon: 'publisher',
    extensions: ['pub'],
    mediaTypes: ['application/vnd.ms-publisher', 'application/x-mspublisher'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'loopComponent');
    },
    documentIcon: 'loop',
    extensions: ['loop', 'fluid'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'microsoftWhiteboard');
    },
    documentIcon: 'whiteboard',
    extensions: ['whiteboard'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'infopathForm');
    },
    documentIcon: 'infopath',
    extensions: ['xsn', 'xsf'],
    mediaTypes: ['application/vnd.ms-infopath'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'clipchampProject');
    },
    documentIcon: 'clipchamp',
    extensions: ['clipchamp'],
  },
  {
    kind: 'archive',
    get label() {
      return displayText('content', 'sharepointSolution');
    },
    documentIcon: 'sharepoint',
    extensions: ['sppkg', 'wsp'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'opendocumentText');
    },
    extensions: ['odt'],
    mediaTypes: ['application/vnd.oasis.opendocument.text'],
  },
  {
    kind: 'spreadsheet',
    get label() {
      return displayText('content', 'opendocumentSpreadsheet');
    },
    extensions: ['ods'],
    mediaTypes: ['application/vnd.oasis.opendocument.spreadsheet'],
  },
  {
    kind: 'presentation',
    get label() {
      return displayText('content', 'opendocumentPresentation');
    },
    extensions: ['odp'],
    mediaTypes: ['application/vnd.oasis.opendocument.presentation'],
  },
  {
    kind: 'document',
    get label() {
      return displayText('content', 'rtfDocument');
    },
    extensions: ['rtf'],
    mediaTypes: ['application/rtf', 'text/rtf'],
  },
  {
    kind: 'pdf',
    get label() {
      return displayText('content', 'pdfDocument');
    },
    documentIcon: 'pdf',
    extensions: ['pdf'],
    mediaTypes: ['application/pdf'],
  },
  {
    kind: 'image',
    get label() {
      return displayText('content', 'pngImage');
    },
    extensions: ['png'],
    mediaTypes: ['image/png'],
  },
  {
    kind: 'image',
    get label() {
      return displayText('content', 'jpegImage');
    },
    extensions: ['jpg', 'jpeg'],
    mediaTypes: ['image/jpeg'],
  },
  {
    kind: 'image',
    get label() {
      return displayText('content', 'gifImage');
    },
    extensions: ['gif'],
    mediaTypes: ['image/gif'],
  },
  {
    kind: 'image',
    get label() {
      return displayText('content', 'webpImage');
    },
    extensions: ['webp'],
    mediaTypes: ['image/webp'],
  },
  {
    kind: 'image',
    get label() {
      return displayText('content', 'svgVectorImage');
    },
    extensions: ['svg'],
    mediaTypes: ['image/svg+xml'],
  },
  {
    kind: 'image',
    get label() {
      return displayText('content', 'outputFileFormatImage');
    },
    extensions: ['bmp', 'tif', 'tiff', 'avif', 'heic', 'heif', 'ico'],
  },
  {
    kind: 'markdown',
    get label() {
      return displayText('content', 'markdownDocument');
    },
    extensions: ['md', 'markdown', 'mdx'],
    mediaTypes: ['text/markdown', 'text/x-markdown'],
  },
  {
    kind: 'text',
    get label() {
      return displayText('content', 'textFile');
    },
    extensions: ['txt'],
    mediaTypes: ['text/plain'],
  },
  {
    kind: 'text',
    get label() {
      return displayText('content', 'logFile');
    },
    extensions: ['log'],
  },
  {
    kind: 'spreadsheet',
    get label() {
      return displayText('content', 'csvSpreadsheet');
    },
    extensions: ['csv'],
    mediaTypes: ['text/csv'],
  },
  {
    kind: 'spreadsheet',
    get label() {
      return displayText('content', 'tsvSpreadsheet');
    },
    extensions: ['tsv'],
    mediaTypes: ['text/tab-separated-values'],
  },
  {
    kind: 'code',
    get label() {
      return displayText('content', 'jsonFile');
    },
    extensions: ['json'],
    mediaTypes: ['application/json'],
  },
  {
    kind: 'code',
    get label() {
      return displayText('content', 'xmlFile');
    },
    extensions: ['xml'],
    mediaTypes: ['application/xml', 'text/xml'],
  },
  {
    kind: 'code',
    get label() {
      return displayText('content', 'yamlFile');
    },
    extensions: ['yaml', 'yml'],
    mediaTypes: ['application/yaml', 'text/yaml'],
  },
  {
    kind: 'code',
    get label() {
      return displayText('content', 'htmlDocument');
    },
    extensions: ['html', 'htm'],
    mediaTypes: ['text/html'],
  },
  {
    kind: 'code',
    get label() {
      return displayText('content', 'sourceCode');
    },
    extensions: [
      'js',
      'mjs',
      'cjs',
      'jsx',
      'ts',
      'tsx',
      'css',
      'vue',
      'py',
      'go',
      'rs',
      'java',
      'c',
      'h',
      'cpp',
      'sql',
      'sh',
      'ps1',
    ],
    mediaTypes: [
      'application/javascript',
      'text/javascript',
      'text/typescript',
      'text/css',
      'text/x-python',
    ],
  },
  {
    kind: 'archive',
    get label() {
      return displayText('content', 'zipArchive');
    },
    extensions: ['zip'],
    mediaTypes: ['application/zip', 'application/x-zip-compressed'],
  },
  {
    kind: 'archive',
    get label() {
      return displayText('content', 'archive');
    },
    extensions: ['7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz'],
    mediaTypes: [
      'application/x-7z-compressed',
      'application/vnd.rar',
      'application/x-rar-compressed',
      'application/x-tar',
      'application/gzip',
    ],
  },
  {
    kind: 'audio',
    get label() {
      return displayText('content', 'audioFile');
    },
    extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'],
  },
  {
    kind: 'video',
    get label() {
      return displayText('content', 'videoFile');
    },
    extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'],
  },
];

const byExtension = new Map(
  formats.flatMap((format) => format.extensions.map((extension) => [extension, format] as const)),
);
const byMediaType = new Map(
  formats.flatMap((format) => format.mediaTypes?.map((type) => [type, format] as const) ?? []),
);
const byMediaFamily = new Map<string, OutputFileFormat>([
  [
    'image',
    {
      kind: 'image',
      get label() {
        return displayText('content', 'outputFileFormatImage');
      },
    },
  ],
  [
    'audio',
    {
      kind: 'audio',
      get label() {
        return displayText('content', 'audioFile');
      },
    },
  ],
  [
    'video',
    {
      kind: 'video',
      get label() {
        return displayText('content', 'videoFile');
      },
    },
  ],
  [
    'text',
    {
      kind: 'text',
      get label() {
        return displayText('content', 'textFile');
      },
    },
  ],
]);

export function outputFileFormat(path: string, mediaType = ''): OutputFileFormat {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  const extension = dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
  const mime = (mediaType.split(';', 1)[0] ?? '').trim().toLowerCase();
  const declared = byMediaType.get(mime);
  const named = byExtension.get(extension);
  if (
    declared &&
    (/^image\/(?:png|jpeg|gif|webp)$/.test(mime) ||
      /^application\/(?:pdf$|json$|vnd\.openxmlformats-officedocument\.)/.test(mime) ||
      (mime === 'application/zip' && named?.kind !== 'archive') ||
      mime === 'text/markdown' ||
      (mime === 'text/plain' &&
        named &&
        !['text', 'code', 'markdown', 'spreadsheet'].includes(named.kind)))
  )
    return declared;
  const sshKey = extension === 'pub' && /(?:^|[/\\])(?:\.ssh[/\\]|id_|ssh_host_)/i.test(path);
  return (
    (sshKey ? undefined : named) ??
    declared ??
    byMediaFamily.get(mime.split('/', 1)[0] ?? '') ?? {
      kind: 'unknown',
      label: displayText('content', 'file'),
    }
  );
}
