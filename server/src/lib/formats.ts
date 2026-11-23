/**
 * What the plugin converts, to what. A fixed list that matches Converter Studio's catalogue
 * (`GET /v1/formats`, 2026-11-22): every source below converts to every target of its rule.
 */

export const RULE_IDS = ['image', 'video', 'document', 'audio'] as const;
export type RuleId = (typeof RULE_IDS)[number];

/** Source formats of each rule (Converter Studio's format ids) and their file extensions. */
export const SOURCES: Record<RuleId, Record<string, readonly string[]>> = {
  // Browsers other than Safari cannot show these; Strapi's sharp leaves HEIC and RAW unprocessed
  // (no thumbnail, no dimensions) and cannot read BMP.
  image: {
    heic: ['heic', 'heif'],
    cr2: ['cr2'],
    nef: ['nef'],
    arw: ['arw'],
    dng: ['dng'],
    tiff: ['tiff', 'tif'],
    bmp: ['bmp'],
  },
  // Containers and codecs that do not play in every browser.
  video: {
    mov: ['mov', 'qt'],
    avi: ['avi'],
    mkv: ['mkv'],
    wmv: ['wmv'],
    flv: ['flv'],
    '3gp': ['3gp', '3g2'],
    webm: ['webm'],
  },
  document: {
    doc: ['doc'],
    docx: ['docx'],
    odt: ['odt'],
    rtf: ['rtf'],
    ppt: ['ppt'],
    pptx: ['pptx'],
    odp: ['odp'],
    xls: ['xls'],
    xlsx: ['xlsx'],
    ods: ['ods'],
  },
  audio: {
    wav: ['wav'],
    aiff: ['aiff', 'aif'],
    flac: ['flac'],
    wma: ['wma'],
  },
};

/** The targets each rule offers; the first is the default. */
export const TARGETS = {
  image: ['jpg', 'webp'],
  video: ['mp4'],
  document: ['pdf'],
  audio: ['mp3'],
} as const satisfies Record<RuleId, readonly string[]>;

export type TargetFormat = (typeof TARGETS)[RuleId][number];

export const TARGET_MIME: Record<TargetFormat, string> = {
  jpg: 'image/jpeg',
  webp: 'image/webp',
  mp4: 'video/mp4',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
};

/** Declared types that identify a source when its name has no extension. */
const MIME_SOURCES: Record<string, string> = {
  'image/heic': 'heic',
  'image/heif': 'heic',
  'image/heic-sequence': 'heic',
  'image/heif-sequence': 'heic',
  'image/x-canon-cr2': 'cr2',
  'image/x-nikon-nef': 'nef',
  'image/x-sony-arw': 'arw',
  'image/x-adobe-dng': 'dng',
  'image/tiff': 'tiff',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'video/quicktime': 'mov',
  'video/x-msvideo': 'avi',
  'video/x-matroska': 'mkv',
  'video/x-ms-wmv': 'wmv',
  'video/x-flv': 'flv',
  'video/3gpp': '3gp',
  'video/3gpp2': '3gp',
  'video/webm': 'webm',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/rtf': 'rtf',
  'text/rtf': 'rtf',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/x-ms-wma': 'wma',
};

export interface SourceFormat {
  rule: RuleId;
  /** Converter Studio's format id, e.g. `heic`. */
  format: string;
  /** The extension the file has (lower case, without the dot), or '' when it has none. */
  extension: string;
}

/** The lower-case extension of a file name, without the dot ('' when it has none). */
export function extensionOf(fileName: string): string {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(fileName.trim());
  return match ? match[1].toLowerCase() : '';
}

/** Which rule and source format a file belongs to, from its extension (or its type). */
export function sourceOf(fileName: string, mime?: string | null): SourceFormat | null {
  const extension = extensionOf(fileName);
  for (const rule of RULE_IDS) {
    for (const [format, extensions] of Object.entries(SOURCES[rule])) {
      if (extension && extensions.includes(extension)) return { rule, format, extension };
    }
  }
  // A known extension of something else (photo.png) wins over a mistaken type.
  if (extension) return null;
  const format = mime ? MIME_SOURCES[mime.toLowerCase().split(';')[0].trim()] : undefined;
  if (!format) return null;
  const rule = RULE_IDS.find((id) => format in SOURCES[id]);
  return rule ? { rule, format, extension } : null;
}

/** Every extension of the given source formats of a rule. */
export function extensionsOf(rule: RuleId, formats: readonly string[]): string[] {
  return formats.flatMap((format) => [...(SOURCES[rule][format] ?? [])]);
}

/**
 * The name a converted file gets: the extension is swapped when the name has one of the
 * source's extensions (`IMG_1234.HEIC` → `IMG_1234.jpg`); any other name (a title an editor
 * typed) is kept as it is.
 */
export function convertedName(name: string, source: SourceFormat, to: TargetFormat): string {
  const trimmed = name.trim();
  const extension = extensionOf(trimmed);
  return extension && SOURCES[source.rule][source.format].includes(extension)
    ? `${trimmed.slice(0, -(extension.length + 1))}.${to}`
    : trimmed;
}

/** A file name for storage: the base of `name` with the target's extension. */
export function storageFileName(name: string, source: SourceFormat, to: TargetFormat): string {
  const trimmed = name.trim() || 'file';
  const extension = extensionOf(trimmed);
  const base =
    extension && SOURCES[source.rule][source.format].includes(extension)
      ? trimmed.slice(0, -(extension.length + 1))
      : trimmed;
  return `${base || 'file'}.${to}`;
}

/** The name sent to Converter Studio: it must end with the source's extension. */
export function sourceFileName(name: string, source: SourceFormat): string {
  const trimmed = name.trim() || 'file';
  const extension = source.extension || SOURCES[source.rule][source.format][0];
  return extensionOf(trimmed) === extension ? trimmed : `${trimmed}.${extension}`;
}
