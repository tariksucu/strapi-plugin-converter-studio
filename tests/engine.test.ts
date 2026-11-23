import type { Core } from '@strapi/strapi';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConversionView } from '../server/src/lib/client';
import { ConverterStudioError } from '../server/src/lib/errors';
import { normalizeSettings, planFor, type Settings } from '../server/src/lib/settings';
import engineService from '../server/src/services/engine';
import type { Job, JobInput, JobState } from '../server/src/services/jobs';
import type { Pause } from '../server/src/services/settings';

const view = (overrides: Partial<ConversionView> = {}): ConversionView => ({
  id: 'conv1234',
  status: 'processing',
  from: 'heic',
  to: 'jpg',
  credits: 1,
  maxCredits: 20,
  progress: null,
  outputName: null,
  outputSize: null,
  downloadUrl: null,
  expiresAt: null,
  error: null,
  ...overrides,
});

/** An engine with in-memory jobs and a scripted Converter Studio client. */
function setup(
  options: {
    settings?: Settings;
    pause?: Pause | null;
    start?: () => Promise<ConversionView>;
    wait?: (view: ConversionView) => Promise<ConversionView>;
    status?: () => Promise<ConversionView>;
  } = {},
) {
  const rows = new Map<number, Job>();
  let nextId = 1;
  let pause = options.pause ?? null;
  const calls = { start: 0, replace: [] as unknown[] };
  const now = new Date().toISOString();
  const jobs = {
    create: (data: JobInput) => {
      const job = { id: nextId++, createdAt: now, updatedAt: now, ...data } as Job;
      rows.set(job.id, job);
      return Promise.resolve(job);
    },
    get: (id: number) => Promise.resolve(rows.get(id) ?? null),
    update: (id: number, data: JobInput) => {
      const job = { ...rows.get(id)!, ...data };
      rows.set(id, job);
      return Promise.resolve(job);
    },
    fail: (id: number, code: string) => {
      rows.set(id, { ...rows.get(id)!, state: 'failed', errorCode: code } as Job);
      return Promise.resolve();
    },
    claim: (id: number, from: JobState | JobState[], data: JobInput) => {
      const job = rows.get(id);
      if (!job || ![from].flat().includes(job.state)) return Promise.resolve(false);
      rows.set(id, { ...job, ...data });
      return Promise.resolve(true);
    },
    stale: () => Promise.resolve([...rows.values()].filter((job) => job.state === 'converting')),
    activeFileIds: () => Promise.resolve(new Set<number>()),
    due: (state: JobState) =>
      Promise.resolve(
        [...rows.values()].filter((job) => job.state === state && job.fileId !== null),
      ),
  };
  const api = {
    start: () => {
      calls.start++;
      return options.start ? options.start() : Promise.resolve(view());
    },
    waitUntil: (current: ConversionView) =>
      options.wait ? options.wait(current) : Promise.resolve(current),
    status: () => (options.status ? options.status() : Promise.resolve(view())),
    download: async (_view: ConversionView, path: string) => {
      await writeFile(path, 'JPEG');
      return 4;
    },
  };
  const settings = {
    get: () => Promise.resolve(options.settings ?? normalizeSettings({})),
    apiKey: () => Promise.resolve(`cvs_live_${'k'.repeat(32)}`),
    client: () => api,
    pause: () => Promise.resolve(pause),
    setPause: (value: Pause | null) => {
      pause = value;
      return Promise.resolve();
    },
    account: () =>
      Promise.resolve({ credits: 0, renewsAt: new Date(Date.now() + 3_600_000).toISOString() }),
  };
  const file = { id: 5, name: 'IMG_1.HEIC', hash: 'IMG_1_abc', ext: '.HEIC', mime: 'image/heic' };
  const library = {
    find: () => Promise.resolve(file),
    readToTemp: async (_file: unknown, directory: string) => {
      const path = join(directory, 'source.heic');
      await writeFile(path, 'HEIC');
      return path;
    },
    replaceWithConverted: (...args: unknown[]) => {
      calls.replace.push(args);
      return Promise.resolve({ originalFileId: 99 });
    },
  };
  const services: Record<string, unknown> = { settings, jobs, library };
  const strapi = {
    plugin: () => ({ service: (name: string) => services[name] }),
    config: { get: () => undefined },
    log: { warn: () => {}, error: () => {}, info: () => {} },
  } as unknown as Core.Strapi;
  return { engine: engineService({ strapi }), rows, calls, getPause: () => pause };
}

const plan = planFor('IMG_1.HEIC', 'image/heic', normalizeSettings({}), 'upload')!;
let dir: string;
let source: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cs-engine-'));
  source = join(dir, 'upload');
  await writeFile(source, 'HEIC');
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const upload = () => ({ path: source, storageName: 'IMG_1.HEIC', name: 'IMG_1.HEIC', size: 4 });

describe('convertUpload', () => {
  it('converts within the wait and hands back the converted file', async () => {
    const { engine, rows } = setup({
      wait: () => Promise.resolve(view({ status: 'done', downloadUrl: 'x' })),
    });
    const outcome = await engine.convertUpload(upload(), plan, normalizeSettings({}), dir);
    expect(outcome).toMatchObject({ kind: 'converted', name: 'IMG_1.jpg', credits: 1 });
    if (outcome.kind !== 'converted') throw new Error('not converted');
    expect(outcome.file).toMatchObject({ originalFilename: 'IMG_1.jpg', mimetype: 'image/jpeg' });
    expect((await readFile(outcome.file.filepath)).toString()).toBe('JPEG');
    expect(rows.get(outcome.jobId)).toMatchObject({
      origin: 'upload',
      fromFormat: 'heic',
      toFormat: 'jpg',
      conversionId: 'conv1234',
      sizeAfter: 4,
    });
  });

  it('leaves slow and expensive conversions for later', async () => {
    const slow = setup();
    expect(await slow.engine.convertUpload(upload(), plan, normalizeSettings({}), dir)).toEqual({
      kind: 'later',
      jobId: 1,
      state: 'waiting',
    });
    const dear = setup({ wait: () => Promise.resolve(view({ status: 'quoted', credits: 40 })) });
    expect(await dear.engine.convertUpload(upload(), plan, normalizeSettings({}), dir)).toEqual({
      kind: 'later',
      jobId: 1,
      state: 'approval',
    });
    expect(dear.rows.get(1)?.credits).toBe(40);
  });

  it('says why a conversion failed', async () => {
    const { engine, rows } = setup({
      wait: () =>
        Promise.resolve(
          view({ status: 'failed', error: { code: 'conversionFailed', message: 'Damaged.' } }),
        ),
    });
    const outcome = await engine.convertUpload(upload(), plan, normalizeSettings({}), dir);
    expect(outcome.kind).toBe('failed');
    expect(rows.get(1)).toMatchObject({ state: 'failed', errorCode: 'conversionFailed' });
  });

  it('pauses when the account is out of credits, until they renew', async () => {
    const { engine, rows, getPause } = setup({
      start: () => Promise.reject(new ConverterStudioError('notEnoughCredits', 'None.')),
    });
    const outcome = await engine.convertUpload(upload(), plan, normalizeSettings({}), dir);
    expect(outcome.kind).toBe('failed');
    expect(rows.get(1)?.errorCode).toBe('notEnoughCredits');
    const pause = getPause();
    expect(pause?.code).toBe('notEnoughCredits');
    expect(Date.parse(pause!.until)).toBeGreaterThan(Date.now() + 3_500_000);
  });

  it('sends nothing while paused', async () => {
    const { engine, calls, rows } = setup({
      pause: { code: 'dailyLimit', until: new Date(Date.now() + 60_000).toISOString() },
    });
    const outcome = await engine.convertUpload(upload(), plan, normalizeSettings({}), dir);
    expect(outcome.kind).toBe('failed');
    expect(calls.start).toBe(0);
    expect(rows.get(1)?.errorCode).toBe('dailyLimit');
  });
});

describe('the background worker', () => {
  it('converts a queued Media Library file and swaps it in, keeping the original', async () => {
    const { engine, rows, calls } = setup({
      wait: () => Promise.resolve(view({ status: 'done', downloadUrl: 'x', credits: 1 })),
    });
    const job = await engine.enqueue(
      [{ id: 5, name: 'IMG_1.HEIC', hash: 'IMG_1_abc', ext: '.HEIC', mime: 'image/heic' } as never],
      normalizeSettings({}),
    );
    expect(job).toBe(1);
    await engine.tick();
    expect(rows.get(1)).toMatchObject({ state: 'done', originalFileId: 99, credits: 1 });
    expect(calls.replace).toHaveLength(1);
    const [, converted, keep] = calls.replace[0] as [unknown, { name: string }, boolean];
    expect(converted.name).toBe('IMG_1.jpg');
    expect(keep).toBe(true);
  });

  it('puts a file back in the queue when the account has no credits', async () => {
    const { engine, rows } = setup({
      start: () => Promise.reject(new ConverterStudioError('monthlyLimit', 'None.')),
    });
    await engine.enqueue(
      [{ id: 5, name: 'a.heic', hash: 'IMG_1_abc', ext: '.heic', mime: 'image/heic' } as never],
      normalizeSettings({}),
    );
    await engine.tick();
    expect(rows.get(1)?.state).toBe('queued');
    expect(rows.get(1)?.nextCheckAt).toBeTruthy();
  });

  it('does not convert a file that was replaced in the meantime', async () => {
    const { engine, rows, calls } = setup();
    await engine.enqueue(
      [{ id: 5, name: 'a.heic', hash: 'other-hash', ext: '.heic', mime: 'image/heic' } as never],
      normalizeSettings({}),
    );
    await engine.tick();
    expect(rows.get(1)).toMatchObject({ state: 'failed', errorCode: 'fileChanged' });
    expect(calls.start).toBe(0);
  });

  it('recovers conversions whose server stopped', async () => {
    const { engine, rows } = setup({ status: () => Promise.resolve(view()) });
    rows.set(1, { id: 1, state: 'converting', fileId: null, conversionId: 'c' } as Job);
    rows.set(2, { id: 2, state: 'converting', fileId: 5, conversionId: 'c2' } as Job);
    await engine.tick();
    expect(rows.get(1)).toMatchObject({ state: 'failed', errorCode: 'interrupted' });
    // Followed again in the same round, and still converting at Converter Studio.
    expect(rows.get(2)?.state).toBe('waiting');
  });
});
