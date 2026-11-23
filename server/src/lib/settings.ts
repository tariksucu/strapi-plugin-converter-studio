import {
  RULE_IDS,
  SOURCES,
  TARGETS,
  sourceOf,
  type RuleId,
  type SourceFormat,
  type TargetFormat,
} from './formats';

/** The settings an administrator chooses on the settings page (stored in Strapi's database). */

export const QUALITIES = ['high', 'balanced', 'small'] as const;
export const LONG_SIDES = ['2560', '1920', '1280'] as const;
export const VIDEO_HEIGHTS = ['1080', '720', '480'] as const;
export const AUDIO_BITRATES = ['128', '192', '256', '320'] as const;

type Quality = (typeof QUALITIES)[number];

interface RuleBase {
  /** Convert matching uploads automatically. */
  onUpload: boolean;
  /** The source formats (Converter Studio's ids) this rule takes. */
  sources: string[];
}

export interface ImageRule extends RuleBase {
  target: (typeof TARGETS.image)[number];
  quality: Quality;
  /** The longer side at most, in pixels (never upscaled); null keeps the size. */
  longSide: (typeof LONG_SIDES)[number] | null;
  /** Keep the camera details (EXIF) and the GPS location; removed by default, for privacy. */
  keepMetadata: boolean;
}

export interface VideoRule extends RuleBase {
  target: (typeof TARGETS.video)[number];
  quality: Quality;
  /** The frame's height at most (never upscaled); null keeps it. */
  height: (typeof VIDEO_HEIGHTS)[number] | null;
}

export interface DocumentRule extends RuleBase {
  target: (typeof TARGETS.document)[number];
}

export interface AudioRule extends RuleBase {
  target: (typeof TARGETS.audio)[number];
  bitrate: (typeof AUDIO_BITRATES)[number];
}

export interface Settings {
  /** Which uploads are converted: from the admin panel, and from the Content API. */
  uploads: { admin: boolean; contentApi: boolean };
  rules: { image: ImageRule; video: VideoRule; document: DocumentRule; audio: AudioRule };
  /** A conversion may cost this many credits without asking; a dearer one waits for approval. */
  maxCredits: number;
  /** How long an upload waits for its conversion before the original is stored for now. */
  uploadWaitSeconds: number;
  /** When an upload cannot be converted: store the original, or refuse the upload. */
  onFailure: 'keep' | 'refuse';
  /** Keep the original as a file of its own (in the folder "Converter Studio originals"). */
  keepOriginals: { library: boolean; uploads: boolean };
}

export const LIMITS = {
  maxCredits: { min: 0, max: 1000 },
  uploadWaitSeconds: { min: 5, max: 600 },
} as const;

export const DEFAULT_SETTINGS: Settings = {
  uploads: { admin: true, contentApi: false },
  rules: {
    image: {
      onUpload: true,
      sources: ['heic', 'cr2', 'nef', 'arw', 'dng', 'tiff', 'bmp'],
      target: 'jpg',
      quality: 'high',
      longSide: null,
      keepMetadata: false,
    },
    video: {
      onUpload: true,
      sources: ['mov', 'avi', 'mkv', 'wmv', 'flv', '3gp'],
      target: 'mp4',
      quality: 'balanced',
      height: '1080',
    },
    document: {
      onUpload: false,
      sources: Object.keys(SOURCES.document),
      target: 'pdf',
    },
    audio: {
      onUpload: false,
      sources: ['wav', 'aiff', 'flac', 'wma'],
      target: 'mp3',
      bitrate: '192',
    },
  },
  maxCredits: 20,
  uploadWaitSeconds: 60,
  onFailure: 'keep',
  keepOriginals: { library: true, uploads: false },
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function oneOfOrNull<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T | null,
): T | null {
  if (value === null || value === '') return null;
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function integer(value: unknown, limits: { min: number; max: number }, fallback: number) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number)
    ? Math.min(limits.max, Math.max(limits.min, number))
    : fallback;
}

function sources(rule: RuleId, value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const known = Object.keys(SOURCES[rule]);
  return known.filter((format) => value.includes(format));
}

/** Settings from anything (the stored value, a request body): unknown fields are dropped and
 * wrong values fall back to the defaults. */
export function normalizeSettings(input: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const raw = isObject(input) ? input : {};
  const uploads = isObject(raw.uploads) ? raw.uploads : {};
  const rules = isObject(raw.rules) ? raw.rules : {};
  const rule = (id: RuleId) => (isObject(rules[id]) ? rules[id] : {});
  const image = rule('image');
  const video = rule('video');
  const document = rule('document');
  const audio = rule('audio');
  const keep = isObject(raw.keepOriginals) ? raw.keepOriginals : {};
  return {
    uploads: {
      admin: bool(uploads.admin, base.uploads.admin),
      contentApi: bool(uploads.contentApi, base.uploads.contentApi),
    },
    rules: {
      image: {
        onUpload: bool(image.onUpload, base.rules.image.onUpload),
        sources: sources('image', image.sources, base.rules.image.sources),
        target: oneOf(image.target, TARGETS.image, base.rules.image.target),
        quality: oneOf(image.quality, QUALITIES, base.rules.image.quality),
        longSide: oneOfOrNull(image.longSide, LONG_SIDES, base.rules.image.longSide),
        keepMetadata: bool(image.keepMetadata, base.rules.image.keepMetadata),
      },
      video: {
        onUpload: bool(video.onUpload, base.rules.video.onUpload),
        sources: sources('video', video.sources, base.rules.video.sources),
        target: oneOf(video.target, TARGETS.video, base.rules.video.target),
        quality: oneOf(video.quality, QUALITIES, base.rules.video.quality),
        height: oneOfOrNull(video.height, VIDEO_HEIGHTS, base.rules.video.height),
      },
      document: {
        onUpload: bool(document.onUpload, base.rules.document.onUpload),
        sources: sources('document', document.sources, base.rules.document.sources),
        target: oneOf(document.target, TARGETS.document, base.rules.document.target),
      },
      audio: {
        onUpload: bool(audio.onUpload, base.rules.audio.onUpload),
        sources: sources('audio', audio.sources, base.rules.audio.sources),
        target: oneOf(audio.target, TARGETS.audio, base.rules.audio.target),
        bitrate: oneOf(audio.bitrate, AUDIO_BITRATES, base.rules.audio.bitrate),
      },
    },
    maxCredits: integer(raw.maxCredits, LIMITS.maxCredits, base.maxCredits),
    uploadWaitSeconds: integer(
      raw.uploadWaitSeconds,
      LIMITS.uploadWaitSeconds,
      base.uploadWaitSeconds,
    ),
    onFailure: oneOf(raw.onFailure, ['keep', 'refuse'] as const, base.onFailure),
    keepOriginals: {
      library: bool(keep.library, base.keepOriginals.library),
      uploads: bool(keep.uploads, base.keepOriginals.uploads),
    },
  };
}

/** The options sent to Converter Studio for a rule. */
export function conversionOptions(rule: RuleId, settings: Settings): Record<string, unknown> {
  switch (rule) {
    case 'image': {
      const { quality, longSide, keepMetadata } = settings.rules.image;
      return {
        quality,
        ...(longSide ? { longSide } : {}),
        ...(keepMetadata ? { keepMetadata: true, keepLocation: true } : {}),
      };
    }
    case 'video': {
      const { quality, height } = settings.rules.video;
      return { quality, ...(height ? { height } : {}) };
    }
    case 'audio':
      return { bitrate: settings.rules.audio.bitrate };
    case 'document':
      return {};
  }
}

export interface Plan {
  source: SourceFormat;
  to: TargetFormat;
  options: Record<string, unknown>;
}

/**
 * What a file becomes, or null when it stays as it is. `upload`: only rules that convert
 * uploads; `library`: every rule (an administrator chose to convert the file).
 */
export function planFor(
  fileName: string,
  mime: string | null | undefined,
  settings: Settings,
  purpose: 'upload' | 'library',
): Plan | null {
  const source = sourceOf(fileName, mime);
  if (!source) return null;
  const rule = settings.rules[source.rule];
  if (!rule.sources.includes(source.format)) return null;
  if (purpose === 'upload' && !rule.onUpload) return null;
  return { source, to: rule.target, options: conversionOptions(source.rule, settings) };
}

/** Every rule with the formats it takes (for listing the Media Library's files). */
export function libraryFormats(settings: Settings): { rule: RuleId; formats: string[] }[] {
  return RULE_IDS.map((rule) => ({ rule, formats: settings.rules[rule].sources })).filter(
    (entry) => entry.formats.length > 0,
  );
}
