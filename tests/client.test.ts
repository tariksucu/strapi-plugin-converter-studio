import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConverterStudioClient,
  PLUGIN_VERSION,
  type ConversionView,
} from '../server/src/lib/client';
import { ConverterStudioError } from '../server/src/lib/errors';

const KEY = `cvs_live_${'k'.repeat(32)}`;
const API = 'https://converter.studio/api';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect?: RequestInit['redirect'];
}

/** A fetch that answers from a list of handlers, in order, and records the calls. */
function fakeFetch(handlers: ((call: Call) => Response | Promise<Response>)[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: init.body,
      redirect: init.redirect,
    };
    calls.push(call);
    const handler = handlers.shift();
    if (!handler) throw new Error(`Unexpected request ${call.method} ${url}`);
    return handler(call);
  };
  return { fetch, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const view = (overrides: Partial<ConversionView> = {}): ConversionView => ({
  id: 'conv1234',
  status: 'processing',
  from: 'heic',
  to: 'jpg',
  credits: 1,
  maxCredits: 20,
  progress: 0.5,
  outputName: null,
  outputSize: null,
  downloadUrl: null,
  expiresAt: null,
  error: null,
  ...overrides,
});

const uploadAnswer = (partBytes = 95 * 1024 * 1024) =>
  json(
    {
      id: 'up12345678',
      uploadUrl: `${API}/v1/uploads/up12345678?token=tok`,
      method: 'PUT',
      maxBytes: 1024 * 1024,
      partBytes,
      expiresAt: '2026-11-22T12:00:00Z',
    },
    201,
  );

let dir: string;
let source: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cs-client-'));
  source = join(dir, 'photo.heic');
  await writeFile(source, Buffer.from('0123456789'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const client = (fetch: ReturnType<typeof fakeFetch>['fetch'], partBytes?: number) =>
  new ConverterStudioClient({
    apiKey: KEY,
    apiUrl: `${API}/`,
    userAgentSuffix: 'Strapi/5.63.0',
    fetch,
    sleep: async () => {},
    partBytes,
  });

describe('start', () => {
  it('uploads the file, then asks for the conversion', async () => {
    const { fetch, calls } = fakeFetch([
      () => uploadAnswer(),
      () => json({ id: 'up12345678', status: 'ready' }),
      () => json(view(), 201),
    ]);
    const started = await client(fetch).start({
      path: source,
      fileName: 'photo.heic',
      to: 'jpg',
      options: { quality: 'high' },
      maxCredits: 20,
    });
    expect(started.status).toBe('processing');
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${API}/v1/uploads`,
      `PUT ${API}/v1/uploads/up12345678?token=tok`,
      `POST ${API}/v1/conversions`,
    ]);
    expect(JSON.parse(calls[0].body as string)).toEqual({ fileName: 'photo.heic', size: 10 });
    expect(JSON.parse(calls[2].body as string)).toEqual({
      uploadId: 'up12345678',
      to: 'jpg',
      options: { quality: 'high' },
      maxCredits: 20,
    });
    expect(calls[0].headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0].headers['User-Agent']).toBe(
      `ConverterStudio-Strapi/${PLUGIN_VERSION} Strapi/5.63.0`,
    );
    expect(calls[0].redirect).toBe('error');
    // The plugin names itself with its version (PLUGIN_VERSION, held to package.json's).
    expect(calls[0].headers['X-Converter-Studio-Client']).toBe(`strapi/${PLUGIN_VERSION}`);
    expect(calls[2].headers['X-Converter-Studio-Client']).toBe(`strapi/${PLUGIN_VERSION}`);
    expect(calls[1].headers['X-Converter-Studio-Client']).toBeUndefined();
  });

  it('never sends the key with the upload itself', async () => {
    const { fetch, calls } = fakeFetch([
      () => uploadAnswer(),
      () => json({ status: 'ready' }),
      () => json(view(), 201),
    ]);
    await client(fetch).start({ path: source, fileName: 'a.heic', to: 'jpg', maxCredits: 1 });
    expect(calls[1].headers.Authorization).toBeUndefined();
    expect(Buffer.from(calls[1].body as Uint8Array).toString()).toBe('0123456789');
  });

  it('sends a large file in parts, and goes on from what the server has', async () => {
    const { fetch, calls } = fakeFetch([
      () => uploadAnswer(4),
      () => json({ status: 'partial', received: 4 }),
      // A part the server did not take: it says where it is.
      () =>
        json({ error: { code: 'invalidRequest', message: 'gap', params: { received: 6 } } }, 409),
      () => json({ status: 'ready' }),
      () => json(view(), 201),
    ]);
    await client(fetch, 1024).start({ path: source, fileName: 'a.heic', to: 'jpg', maxCredits: 1 });
    const puts = calls.filter((call) => call.method === 'PUT');
    expect(puts.map((call) => call.headers['Upload-Offset'])).toEqual(['0', '4', '6']);
    expect(puts.map((call) => Buffer.from(call.body as Uint8Array).toString())).toEqual([
      '0123',
      '4567',
      '6789',
    ]);
    expect(calls.at(-1)?.url).toBe(`${API}/v1/conversions`);
  });

  it('sends a small file in one request, without Upload-Offset', async () => {
    const { fetch, calls } = fakeFetch([
      () => uploadAnswer(),
      () => json({ status: 'ready' }),
      () => json(view(), 201),
    ]);
    await client(fetch).start({ path: source, fileName: 'a.heic', to: 'jpg', maxCredits: 1 });
    expect(calls[1].headers['Upload-Offset']).toBeUndefined();
  });

  it('refuses a file larger than the plan allows before sending it', async () => {
    await writeFile(source, Buffer.alloc(2 * 1024 * 1024));
    const { fetch, calls } = fakeFetch([() => uploadAnswer()]);
    await expect(
      client(fetch).start({ path: source, fileName: 'a.heic', to: 'jpg', maxCredits: 1 }),
    ).rejects.toMatchObject({ code: 'fileTooLarge' });
    expect(calls).toHaveLength(1);
  });

  it('refuses an upload link to another host', async () => {
    const { fetch } = fakeFetch([
      () =>
        json(
          { id: 'x', uploadUrl: 'https://evil.example/upload', maxBytes: 100, partBytes: 100 },
          201,
        ),
    ]);
    await expect(
      client(fetch).start({ path: source, fileName: 'a.heic', to: 'jpg', maxCredits: 1 }),
    ).rejects.toMatchObject({ code: 'invalidRequest' });
  });
});

describe('errors', () => {
  it('turns API errors into codes', async () => {
    const answers: [number, unknown, string][] = [
      [402, { error: { code: 'notEnoughCredits', message: 'No credits.' } }, 'notEnoughCredits'],
      [402, {}, 'notEnoughCredits'],
      [401, { error: { code: 'invalidApiKey' } }, 'invalidApiKey'],
      [413, 'not json', 'fileTooLarge'],
      [400, { error: { code: 'somethingNew' } }, 'unknown'],
    ];
    for (const [status, body, code] of answers) {
      const { fetch } = fakeFetch([() => json(body, status)]);
      await expect(client(fetch).account()).rejects.toMatchObject({ code, status });
    }
  });

  it('tries again while the API is busy, waiting as long as it says', async () => {
    const waits: number[] = [];
    const { fetch, calls } = fakeFetch([
      () => json({ error: { code: 'serverBusy' } }, 503, { 'Retry-After': '7' }),
      () => json({ error: { code: 'tooManyRequests' } }, 429),
      () => json({ plan: 'pro', credits: 5, maxFileBytes: 10, email: 'a@b.c' }),
    ]);
    const api = new ConverterStudioClient({
      apiKey: KEY,
      apiUrl: API,
      fetch,
      sleep: (ms) => Promise.resolve(void waits.push(ms)),
    });
    const account = await api.account();
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([7000, 2000]);
    expect(account).toEqual({
      plan: 'pro',
      credits: 5,
      allowance: null,
      packs: 0,
      renewsAt: null,
      maxFileBytes: 10,
    });
    expect('email' in account).toBe(false);
  });

  it('does not hammer an API that counts uploads over hours', async () => {
    const { fetch, calls } = fakeFetch([() => json({ error: { code: 'tooManyPending' } }, 429)]);
    await expect(client(fetch).account()).rejects.toMatchObject({ code: 'tooManyPending' });
    expect(calls).toHaveLength(1);
  });

  it('says when Converter Studio cannot be reached', async () => {
    const { fetch, calls } = fakeFetch(
      Array.from({ length: 4 }, () => () => Promise.reject(new TypeError('fetch failed'))),
    );
    const error = await client(fetch)
      .account()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConverterStudioError);
    expect((error as ConverterStudioError).code).toBe('network');
    expect((error as ConverterStudioError).message).not.toContain(KEY);
    expect(calls).toHaveLength(4);
  });
});

describe('following and downloading', () => {
  it('waits with long polls until the conversion settles', async () => {
    const { fetch, calls } = fakeFetch([
      () => json(view({ status: 'processing' })),
      () => json(view({ status: 'done', downloadUrl: `${API}/v1/files/x?token=t` })),
    ]);
    const done = await client(fetch).waitUntil(view({ status: 'queued' }), Date.now() + 120_000);
    expect(done.status).toBe('done');
    expect(calls[0].url).toBe(`${API}/v1/conversions/conv1234?wait=30`);
  });

  it('returns an unsettled conversion once the deadline passes', async () => {
    const { fetch, calls } = fakeFetch([]);
    const later = await client(fetch).waitUntil(view({ status: 'processing' }), Date.now() - 1);
    expect(later.status).toBe('processing');
    expect(calls).toHaveLength(0);
  });

  it('stops at a price above the limit', async () => {
    const { fetch } = fakeFetch([() => json(view({ status: 'quoted', credits: 40 }))]);
    const quoted = await client(fetch).waitUntil(view(), Date.now() + 60_000);
    expect(quoted).toMatchObject({ status: 'quoted', credits: 40 });
  });

  it('downloads the result to a file, without the key', async () => {
    const { fetch, calls } = fakeFetch([() => new Response('JPEGDATA')]);
    const destination = join(dir, 'result.jpg');
    const size = await client(fetch).download(
      view({ status: 'done', downloadUrl: 'https://files.converter.studio/r/1?token=t' }),
      destination,
    );
    expect(size).toBe(8);
    expect((await readFile(destination)).toString()).toBe('JPEGDATA');
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(calls[0].redirect).toBe('follow');
  });

  it('refuses an empty result and a result on another host', async () => {
    const empty = fakeFetch([() => new Response('')]);
    await expect(
      client(empty.fetch).download(
        view({ status: 'done', downloadUrl: `${API}/r?token=t` }),
        join(dir, 'empty.jpg'),
      ),
    ).rejects.toMatchObject({ code: 'resultDownloadFailed' });
    const foreign = fakeFetch([]);
    await expect(
      client(foreign.fetch).download(
        view({ status: 'done', downloadUrl: 'https://converter.studio.evil.example/r' }),
        join(dir, 'x.jpg'),
      ),
    ).rejects.toMatchObject({ code: 'invalidRequest' });
  });

  it('confirms a quoted conversion', async () => {
    const { fetch, calls } = fakeFetch([() => json(view({ status: 'queued' }))]);
    await client(fetch).confirm('conv/1');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: `${API}/v1/conversions/conv%2F1/confirm`,
    });
  });
});
