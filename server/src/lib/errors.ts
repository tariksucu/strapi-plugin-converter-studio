/**
 * Why a conversion did not happen, as a fixed list of codes (never free text), so the admin can
 * explain it in plain words and the plugin can decide whether to try again.
 */

/** Codes Converter Studio's API sends (`{ error: { code, message } }`) that matter here. */
export const API_ERROR_CODES = [
  'notEnoughCredits',
  'dailyLimit',
  'monthlyLimit',
  'invalidApiKey',
  'fileTooLarge',
  'unsupportedConversion',
  'uploadFailed',
  'conversionFailed',
  'outputEmpty',
  'outputWrongFormat',
  'outputUnreadable',
  'fileExpired',
  'serverBusy',
  'tooManyRequests',
  'tooManyPending',
  'tooManyUnconverted',
  'invalidRequest',
  'notFound',
] as const;

/** Codes of the plugin's own. */
export const PLUGIN_ERROR_CODES = [
  /** No API key: neither in config/plugins nor saved on the settings page. */
  'notConfigured',
  /** The saved API key cannot be decrypted (the app's encryption key changed). */
  'storedKeyUnreadable',
  /** Conversions are paused: the account was out of credits, or the key did not work. */
  'paused',
  /** The conversion costs more credits than the limit set on the settings page. */
  'overMaxCredits',
  /** The file could not be read from the Media Library's storage. */
  'sourceUnreadable',
  /** The file is no longer in the Media Library. */
  'fileMissing',
  /** The file was replaced or changed while it was being converted; nothing was swapped. */
  'fileChanged',
  /** The converted file is larger than the Media Library's size limit. */
  'resultTooLarge',
  /** The converted file could not be downloaded. */
  'resultDownloadFailed',
  /** The converted file could not be stored by the upload provider. */
  'storageFailed',
  /** Converter Studio could not be reached. */
  'network',
  /** The conversion did not finish in time. */
  'timeout',
  /** Strapi stopped while the file was being converted. */
  'interrupted',
  /** Anything else. */
  'unknown',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];
export type PluginErrorCode = (typeof PLUGIN_ERROR_CODES)[number];
export type ErrorCode = ApiErrorCode | PluginErrorCode;

const KNOWN = new Set<string>([...API_ERROR_CODES, ...PLUGIN_ERROR_CODES]);

export const toErrorCode = (code: unknown): ErrorCode =>
  typeof code === 'string' && KNOWN.has(code) ? (code as ErrorCode) : 'unknown';

/** What a code means for the conversions that follow. */
export type ErrorKind =
  /** The account has no credits left: pause until they renew. */
  | 'credits'
  /** The API key does not work: pause until it is changed. */
  | 'auth'
  /** Busy or unreachable for now: worth trying again later. */
  | 'transient'
  /** Something about this one file: other files can still go ahead. */
  | 'file';

export function errorKind(code: ErrorCode): ErrorKind {
  switch (code) {
    case 'notEnoughCredits':
    case 'dailyLimit':
    case 'monthlyLimit':
      return 'credits';
    case 'invalidApiKey':
    case 'notConfigured':
    case 'storedKeyUnreadable':
      return 'auth';
    case 'serverBusy':
    case 'tooManyRequests':
    case 'tooManyPending':
    case 'tooManyUnconverted':
    case 'network':
    case 'timeout':
    case 'interrupted':
    case 'paused':
      return 'transient';
    default:
      return 'file';
  }
}

/** An error from Converter Studio or from the plugin's own checks, with a code from the list. */
export class ConverterStudioError extends Error {
  readonly code: ErrorCode;
  readonly status: number | null;
  /** Seconds to wait before trying again, when the server said so (`Retry-After`). */
  readonly retryAfter: number | null;

  constructor(
    code: ErrorCode,
    message: string,
    options: { status?: number | null; retryAfter?: number | null; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ConverterStudioError';
    this.code = code;
    this.status = options.status ?? null;
    this.retryAfter = options.retryAfter ?? null;
  }

  get kind(): ErrorKind {
    return errorKind(this.code);
  }
}

/** Any thrown value as a ConverterStudioError (unknown ones become `unknown`). */
export function asConverterStudioError(error: unknown): ConverterStudioError {
  if (error instanceof ConverterStudioError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ConverterStudioError('unknown', message, { cause: error });
}

/** Plain-English words for each code, for logs, refused uploads and the admin. */
export const ERROR_TEXT: Record<ErrorCode, string> = {
  notEnoughCredits: 'Not enough credits left on the Converter Studio account.',
  dailyLimit: "The Converter Studio account's daily credits are used up.",
  monthlyLimit: "The Converter Studio account's monthly credits are used up.",
  invalidApiKey: 'The Converter Studio API key does not work (wrong or deleted).',
  fileTooLarge: 'The file is larger than the Converter Studio plan allows.',
  unsupportedConversion: 'Converter Studio cannot convert this file to the chosen format.',
  uploadFailed: 'The file could not be uploaded to Converter Studio.',
  conversionFailed: 'The conversion failed (the file may be damaged); no credits were charged.',
  outputEmpty: 'The conversion produced an empty file; no credits were charged.',
  outputWrongFormat: 'The conversion produced the wrong format; no credits were charged.',
  outputUnreadable: 'The conversion produced a damaged file; no credits were charged.',
  fileExpired: 'The converted file expired before it was downloaded.',
  serverBusy: 'Converter Studio is busy; try again in a few minutes.',
  tooManyRequests: 'Too many requests to Converter Studio; try again in a minute.',
  tooManyPending: 'Too many uploads are waiting at Converter Studio; try again later.',
  tooManyUnconverted: 'Uploads to Converter Studio are paused for a while; try again later.',
  invalidRequest: 'Converter Studio did not accept the request.',
  notFound: 'Converter Studio no longer has this conversion.',
  notConfigured: 'No Converter Studio API key is set (Settings → Converter Studio).',
  storedKeyUnreadable:
    "The saved API key cannot be read (the app's encryption key changed); enter it again.",
  paused: 'Conversions are paused until the Converter Studio account has credits again.',
  overMaxCredits: 'The conversion costs more credits than the limit set in the settings.',
  sourceUnreadable: "The file could not be read from the Media Library's storage.",
  fileMissing: 'The file is no longer in the Media Library.',
  fileChanged: 'The file was changed while it was being converted, so nothing was replaced.',
  resultTooLarge: "The converted file is larger than the Media Library's size limit.",
  resultDownloadFailed: 'The converted file could not be downloaded from Converter Studio.',
  storageFailed: 'The converted file could not be stored in the Media Library.',
  network: 'Converter Studio could not be reached.',
  timeout: 'The conversion did not finish in time.',
  interrupted: 'Strapi stopped while the file was being converted.',
  unknown: 'Something went wrong.',
};
