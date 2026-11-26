import { createWriteStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ConverterStudioError, toErrorCode, type ErrorCode } from './errors';
import type { TargetFormat } from './formats';

/**
 * A small client for Converter Studio's public REST API (https://converter.studio/developers):
 * upload a file from disk (in parts when it is large), start a conversion, follow it and
 * download the result to disk. No dependencies: it uses the `fetch` of Node 20+.
 */

export const PLUGIN_VERSION = '1.0.1';
/** Names this plugin on its API calls (Converter Studio's statistics of its connectors). */
export const CLIENT_HEADER = { 'X-Converter-Studio-Client': `strapi/${PLUGIN_VERSION}` };
export const DEFAULT_API_URL = 'https://converter.studio/api';
/** Files up to this size go in one request; larger ones in parts of this size. */
export const PART_BYTES = 32 * 1024 * 1024;

export type ConversionStatus =
  | 'fetching'
  | 'waiting_for_upload'
  | 'measuring'
  | 'quoted'
  | 'queued'
  | 'processing'
  | 'done'
  | 'failed'
  | 'expired'
  | 'canceled';

/** A conversion as the API shows it (`GET /v1/conversions/:id`). */
export interface ConversionView {
  id: string;
  status: ConversionStatus;
  from: string | null;
  to: string | null;
  credits: number | null;
  maxCredits: number | null;
  progress: number | null;
  outputName: string | null;
  outputSize: number | null;
  downloadUrl: string | null;
  expiresAt: string | null;
  error: { code: string; message: string } | null;
}

interface UploadView {
  id: string;
  uploadUrl: string;
  maxBytes: number;
  partBytes: number;
}

/** The account behind the API key (`GET /v1/account`), without its e-mail address. */
export interface AccountView {
  plan: string;
  credits: number;
  allowance: { used: number; limit: number; per: 'day' | 'month' } | null;
  packs: number;
  renewsAt: string | null;
  maxFileBytes: number;
}

export interface StartInput {
  path: string;
  fileName: string;
  to: TargetFormat;
  options?: Record<string, unknown>;
  /** Goes ahead on its own up to this many credits; a dearer conversion stays `quoted`. */
  maxCredits: number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  apiKey: string;
  /** `https://converter.studio/api`, or the address of a test server. */
  apiUrl: string;
  /** Added to the User-Agent, e.g. `Strapi/5.63.0`. */
  userAgentSuffix?: string;
  fetch?: FetchLike;
  /** How often a busy or unreachable API is tried again (default 3). */
  retries?: number;
  /** Waits between tries; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Files up to this size go in one request (default PART_BYTES); replaced in tests. */
  partBytes?: number;
}

/** Statuses after which nothing happens without us (`quoted` waits for a confirmation). */
export const SETTLED: ReadonlySet<ConversionStatus> = new Set([
  'done',
  'failed',
  'expired',
  'canceled',
  'quoted',
]);
const RETRY_STATUS = new Set([429, 502, 503, 504]);
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ConverterStudioClient {
  private readonly apiKey: string;
  private readonly apiUrl: string;
  private readonly apiHost: string;
  private readonly userAgent: string;
  private readonly fetch: FetchLike;
  private readonly retries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly partBytes: number;

  constructor(options: ClientOptions) {
    this.apiKey = options.apiKey;
    this.apiUrl = options.apiUrl.replace(/\/+$/, '');
    this.apiHost = new URL(this.apiUrl).hostname;
    this.userAgent = `ConverterStudio-Strapi/${PLUGIN_VERSION}${
      options.userAgentSuffix ? ` ${options.userAgentSuffix}` : ''
    }`;
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.retries = options.retries ?? 3;
    this.sleep = options.sleep ?? defaultSleep;
    this.partBytes = options.partBytes ?? PART_BYTES;
  }

  /** The account's plan and credits. */
  async account(): Promise<AccountView> {
    const body = await this.json<AccountView & { email?: string }>('GET', '/v1/account');
    return {
      plan: body.plan,
      credits: body.credits,
      allowance: body.allowance ?? null,
      packs: body.packs ?? 0,
      renewsAt: body.renewsAt ?? null,
      maxFileBytes: body.maxFileBytes,
    };
  }

  /** Uploads a file from disk and starts converting it. */
  async start(input: StartInput): Promise<ConversionView> {
    const { size } = await stat(input.path);
    if (size === 0) throw new ConverterStudioError('sourceUnreadable', 'The file is empty.');
    const upload = await this.json<UploadView>('POST', '/v1/uploads', {
      fileName: input.fileName,
      size,
    });
    if (upload.maxBytes && size > upload.maxBytes)
      throw new ConverterStudioError('fileTooLarge', 'The file is larger than the plan allows.');
    await this.sendFile(upload, input.path, size);
    return this.json<ConversionView>('POST', '/v1/conversions', {
      uploadId: upload.id,
      to: input.to,
      ...(input.options && Object.keys(input.options).length ? { options: input.options } : {}),
      maxCredits: input.maxCredits,
    });
  }

  /** A conversion's state; with `waitSeconds`, the API answers once it changes (at most 60 s). */
  status(id: string, waitSeconds = 0): Promise<ConversionView> {
    const wait = Math.max(0, Math.min(60, Math.floor(waitSeconds)));
    return this.json<ConversionView>(
      'GET',
      `/v1/conversions/${encodeURIComponent(id)}${wait > 0 ? `?wait=${wait}` : ''}`,
    );
  }

  /** Follows a conversion until it settles or `deadline` (epoch ms) passes. */
  async waitUntil(view: ConversionView, deadline: number): Promise<ConversionView> {
    let current = view;
    while (!SETTLED.has(current.status)) {
      const left = Math.floor((deadline - Date.now()) / 1000);
      if (left <= 0) return current;
      current = await this.status(current.id, Math.min(30, left));
    }
    return current;
  }

  /** Goes ahead with a conversion priced above its `maxCredits`. */
  confirm(id: string): Promise<ConversionView> {
    return this.json<ConversionView>('POST', `/v1/conversions/${encodeURIComponent(id)}/confirm`);
  }

  /** Downloads a finished conversion's result to `destination`; its size in bytes. */
  async download(view: ConversionView, destination: string): Promise<number> {
    if (!view.downloadUrl)
      throw new ConverterStudioError('resultDownloadFailed', 'The conversion has no result.');
    const url = this.checkedUrl(view.downloadUrl);
    const response = await this.send(url, { method: 'GET' }, 'resultDownloadFailed');
    if (!response.body)
      throw new ConverterStudioError('resultDownloadFailed', 'The converted file was empty.');
    try {
      await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
    } catch (cause) {
      await rm(destination, { force: true });
      throw new ConverterStudioError(
        'resultDownloadFailed',
        'The converted file could not be downloaded.',
        { cause },
      );
    }
    const { size } = await stat(destination);
    if (size === 0)
      throw new ConverterStudioError('resultDownloadFailed', 'The converted file was empty.');
    return size;
  }

  /** Sends the file to the upload's URL: in one request, or in parts with `Upload-Offset`. */
  private async sendFile(upload: UploadView, path: string, size: number): Promise<void> {
    const url = this.checkedUrl(upload.uploadUrl);
    const part = Math.max(1, Math.min(this.partBytes, upload.partBytes || this.partBytes));
    const handle = await open(path, 'r');
    try {
      let offset = 0;
      while (offset < size) {
        const length = Math.min(part, size - offset);
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        if (bytesRead !== length)
          throw new ConverterStudioError('sourceUnreadable', 'The file changed while uploading.');
        const inParts = size > part;
        const response = await this.send(
          url,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/octet-stream',
              ...(inParts ? { 'Upload-Offset': String(offset) } : {}),
            },
            body: buffer,
          },
          'uploadFailed',
        );
        const body = (await response.json().catch(() => ({}))) as {
          status?: string;
          received?: number;
        };
        if (body.status === 'ready') return;
        offset =
          typeof body.received === 'number' && body.received > offset
            ? body.received
            : offset + length;
      }
    } finally {
      await handle.close();
    }
  }

  /**
   * Upload and download links carry their own token, so the API key is never sent with them;
   * they must point at the API's host (or one of its subdomains).
   */
  private checkedUrl(raw: string): string {
    let url: URL;
    try {
      url = new URL(raw, `${this.apiUrl}/`);
    } catch {
      throw new ConverterStudioError('invalidRequest', 'Converter Studio sent an invalid link.');
    }
    const host = url.hostname;
    if (
      !/^https?:$/.test(url.protocol) ||
      (host !== this.apiHost && !host.endsWith(`.${this.apiHost}`))
    )
      throw new ConverterStudioError('invalidRequest', 'Converter Studio sent a foreign link.');
    return url.toString();
  }

  /** A request to the API with the key; its JSON body, or a ConverterStudioError. */
  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.send(`${this.apiUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
        ...CLIENT_HEADER,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return (await response.json()) as T;
  }

  /** Sends a request, trying again while the API is busy or unreachable. */
  private async send(
    url: string,
    init: RequestInit,
    failure: ErrorCode = 'network',
  ): Promise<Response> {
    const headers = {
      'User-Agent': this.userAgent,
      ...(init.headers as Record<string, string> | undefined),
    };
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        // Requests that carry the key never follow a redirect; upload and download links may.
        const redirect = 'Authorization' in headers ? 'error' : 'follow';
        response = await this.fetch(url, { ...init, headers, redirect });
      } catch (cause) {
        if (attempt < this.retries) {
          await this.sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new ConverterStudioError(
          failure === 'resultDownloadFailed' ? failure : 'network',
          'Converter Studio could not be reached.',
          { cause },
        );
      }
      if (response.ok) return response;
      const error = await readError(response);
      // A part that arrived out of order: the answer says where to go on from.
      if (response.status === 409 && error.received !== null)
        return new Response(JSON.stringify({ status: 'partial', received: error.received }));
      // Uploads waiting or left unconverted are counted over hours: trying again soon cannot help.
      const lasting = error.code === 'tooManyPending' || error.code === 'tooManyUnconverted';
      if (RETRY_STATUS.has(response.status) && attempt < this.retries && !lasting) {
        const wait = error.retryAfter !== null ? error.retryAfter * 1000 : 1000 * 2 ** attempt;
        await this.sleep(Math.min(wait, 30_000));
        continue;
      }
      throw error.code === 'unknown' && failure !== 'network'
        ? new ConverterStudioError(failure, error.message, { status: response.status })
        : error;
    }
  }
}

class ResponseError extends ConverterStudioError {
  /** Bytes the server has, from a 409 answer to a part sent out of order. */
  received: number | null = null;
}

async function readError(response: Response): Promise<ResponseError> {
  const header = response.headers.get('retry-after');
  const retryAfter = header && /^\d+$/.test(header) ? Number(header) : null;
  let code: unknown;
  let received: unknown;
  let message = `Converter Studio answered ${response.status}.`;
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown; message?: unknown; params?: { received?: unknown } };
    };
    code = body.error?.code;
    received = body.error?.params?.received;
    if (typeof body.error?.message === 'string') message = body.error.message;
  } catch {
    // Not JSON (a proxy's error page): the status says enough.
  }
  let errorCode = toErrorCode(code);
  if (errorCode === 'unknown') {
    if (response.status === 401) errorCode = 'invalidApiKey';
    else if (response.status === 402) errorCode = 'notEnoughCredits';
    else if (response.status === 413) errorCode = 'fileTooLarge';
    else if (response.status === 429) errorCode = 'tooManyRequests';
    else if (response.status >= 500) errorCode = 'serverBusy';
  }
  const error = new ResponseError(errorCode, message, { status: response.status, retryAfter });
  if (typeof received === 'number' && Number.isSafeInteger(received)) error.received = received;
  return error;
}
