import type { Core } from '@strapi/strapi';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversionView, ConverterStudioClient } from '../lib/client';
import {
  asConverterStudioError,
  ConverterStudioError,
  toErrorCode,
  type ErrorCode,
} from '../lib/errors';
import {
  convertedName,
  sourceFileName,
  sourceOf,
  storageFileName,
  TARGET_MIME,
  type TargetFormat,
} from '../lib/formats';
import { PLUGIN_ID } from '../lib/ids';
import { conversionOptions, type Plan, type Settings } from '../lib/settings';
import type { Job, JobsService } from './jobs';
import type { LibraryService, LocalFile, StoredFile } from './library';
import type { SettingsService } from './settings';

/**
 * Runs the conversions: right away for an upload (within the settings' wait), and in the
 * background for files of the Media Library and for conversions that took longer.
 */

/** How often the background worker looks for work. */
const TICK_MS = 10_000;
/** How long a background conversion is followed once started, before the worker moves on. */
const BACKGROUND_WAIT_MS = 45_000;
/** How long a conversion already waited for is followed on each round. */
const RECHECK_WAIT_MS = 5_000;
/** Background conversions running at the same time. */
const CONCURRENCY = 2;
/** A job left `converting` for this long lost its server. */
const STALE_MS = 60 * 60_000;
/** A pause for a key that does not work: then the key is tried again. */
const AUTH_PAUSE_MS = 60 * 60_000;
/** A pause for credits when the account does not say when they renew. */
const CREDITS_PAUSE_MS = 60 * 60_000;
const MAX_PAUSE_MS = 31 * 24 * 60 * 60_000;

export interface UploadFile {
  /** Where the uploaded bytes are. */
  path: string;
  /** The name the file is stored under (the uploaded file's name). */
  storageName: string;
  /** The name shown in the Media Library (fileInfo.name, or the file's name). */
  name: string;
  size: number;
}

export type UploadOutcome =
  | {
      kind: 'converted';
      jobId: number;
      file: LocalFile;
      name: string;
      credits: number | null;
    }
  /**
   * Still converting, waiting for approval, or too large to send while the upload waits: the
   * original is stored now and replaced once the conversion is done.
   */
  | { kind: 'later'; jobId: number; state: 'waiting' | 'approval' | 'queued' }
  | { kind: 'failed'; jobId: number; error: ConverterStudioError };

const errorOf = (view: ConversionView): ConverterStudioError => {
  if (view.status === 'expired') return new ConverterStudioError('fileExpired', 'Expired.');
  const code = toErrorCode(view.error?.code ?? 'conversionFailed');
  return new ConverterStudioError(
    code === 'unknown' ? 'conversionFailed' : code,
    view.error?.message ?? `The conversion ${view.status}.`,
  );
};

const engineService = ({ strapi }: { strapi: Core.Strapi }) => {
  const plugin = () => strapi.plugin(PLUGIN_ID);
  const settings = () => plugin().service<SettingsService>('settings');
  const jobs = () => plugin().service<JobsService>('jobs');
  const library = () => plugin().service<LibraryService>('library');
  let timer: NodeJS.Timeout | null = null;
  let ticking: Promise<void> | null = null;
  let stopped = false;

  /** Pauses conversions when the account is out of credits or the key does not work. */
  async function noteFailure(error: ConverterStudioError): Promise<void> {
    if (error.kind === 'credits') {
      let until = Date.now() + CREDITS_PAUSE_MS;
      try {
        const renews = (await settings().account(true)).renewsAt;
        if (renews && Date.parse(renews) > Date.now())
          until = Math.min(Date.parse(renews), Date.now() + MAX_PAUSE_MS);
      } catch {
        // The account could not be read: the default pause.
      }
      await settings().setPause({ code: error.code, until: new Date(until).toISOString() });
      strapi.log.warn(
        `[converter-studio] ${error.code}: conversions are paused until ${new Date(until).toISOString()}.`,
      );
    } else if (error.code === 'invalidApiKey') {
      await settings().setPause({
        code: error.code,
        until: new Date(Date.now() + AUTH_PAUSE_MS).toISOString(),
      });
      strapi.log.warn('[converter-studio] The API key does not work: conversions are paused.');
    }
  }

  /** The error that stops a conversion before it starts: no key, or a pause. */
  async function blocker(): Promise<ConverterStudioError | null> {
    const pause = await settings().pause();
    if (pause) return new ConverterStudioError(toErrorCode(pause.code), 'Conversions are paused.');
    try {
      await settings().apiKey();
    } catch (error) {
      return asConverterStudioError(error);
    }
    return null;
  }

  const client = async (): Promise<ConverterStudioClient> =>
    settings().client(await settings().apiKey());

  /** Downloads a finished conversion next to the other temporary files. */
  async function fetchResult(
    api: ConverterStudioClient,
    view: ConversionView,
    directory: string,
    storageName: string,
    to: TargetFormat,
  ): Promise<LocalFile> {
    const path = join(directory, `result.${to}`);
    const size = await api.download(view, path);
    return { filepath: path, originalFilename: storageName, mimetype: TARGET_MIME[to], size };
  }

  return {
    /**
     * Converts an uploaded file before Strapi stores it, waiting at most the settings' upload
     * wait. Its job is recorded at once and linked to the stored file by `linkUpload`.
     */
    async convertUpload(
      file: UploadFile,
      plan: Plan,
      current: Settings,
      directory: string,
    ): Promise<UploadOutcome> {
      const job = await jobs().create({
        state: 'converting',
        origin: 'upload',
        rule: plan.source.rule,
        fromFormat: plan.source.format,
        toFormat: plan.to,
        fileName: file.name,
        sizeBefore: file.size,
      });
      const deadline = Date.now() + current.uploadWaitSeconds * 1000;
      const blocked = await blocker();
      if (blocked) {
        await jobs().fail(job.id, blocked.code);
        return { kind: 'failed', jobId: job.id, error: blocked };
      }
      try {
        const api = await client();
        let view = await api.start({
          path: file.path,
          fileName: sourceFileName(file.storageName, plan.source),
          to: plan.to,
          options: plan.options,
          maxCredits: current.maxCredits,
        });
        await jobs().update(job.id, { conversionId: view.id, credits: view.credits });
        view = await api.waitUntil(view, deadline);
        if (view.status === 'done') {
          const result = await fetchResult(
            api,
            view,
            directory,
            storageFileName(file.storageName, plan.source, plan.to),
            plan.to,
          );
          const sizeLimit = strapi.config.get('plugin::upload.sizeLimit');
          if (typeof sizeLimit === 'number' && result.size > sizeLimit)
            throw new ConverterStudioError('resultTooLarge', 'The converted file is too large.');
          await jobs().update(job.id, { credits: view.credits, sizeAfter: result.size });
          return {
            kind: 'converted',
            jobId: job.id,
            file: result,
            name: convertedName(file.name, plan.source, plan.to),
            credits: view.credits,
          };
        }
        if (view.status === 'quoted') {
          await jobs().update(job.id, { credits: view.credits });
          return { kind: 'later', jobId: job.id, state: 'approval' };
        }
        if (['failed', 'expired', 'canceled'].includes(view.status)) throw errorOf(view);
        return { kind: 'later', jobId: job.id, state: 'waiting' };
      } catch (thrown) {
        const error = asConverterStudioError(thrown);
        if (error.code === 'unknown') strapi.log.error(error);
        await noteFailure(error);
        await jobs().fail(job.id, error.code);
        return { kind: 'failed', jobId: job.id, error };
      }
    },

    /**
     * Records a conversion for the background worker, for an upload too large to send to
     * Converter Studio while the editor waits: Strapi stores the original now.
     */
    async deferUpload(file: UploadFile, plan: Plan): Promise<UploadOutcome> {
      const job = await jobs().create({
        state: 'converting',
        origin: 'upload',
        rule: plan.source.rule,
        fromFormat: plan.source.format,
        toFormat: plan.to,
        fileName: file.name,
        sizeBefore: file.size,
      });
      return { kind: 'later', jobId: job.id, state: 'queued' };
    },

    /** Records which stored file an upload's job belongs to, once Strapi stored it. */
    async linkUpload(outcome: UploadOutcome, stored: StoredFile | undefined): Promise<void> {
      if (!stored) {
        await jobs().fail(outcome.jobId, 'storageFailed');
        return;
      }
      const link = { fileId: Number(stored.id), sourceHash: stored.hash };
      if (outcome.kind === 'converted')
        await jobs().update(outcome.jobId, {
          ...link,
          state: 'done',
          finishedAt: new Date() as never,
        });
      else if (outcome.kind === 'later')
        await jobs().update(outcome.jobId, { ...link, state: outcome.state });
      else await jobs().update(outcome.jobId, link);
      if (outcome.kind === 'later') this.kick();
    },

    /** Queues files of the Media Library; how many were queued. */
    async enqueue(files: StoredFile[], current: Settings): Promise<number> {
      const active = await jobs().activeFileIds(files.map((file) => Number(file.id)));
      let queued = 0;
      for (const file of files) {
        if (active.has(Number(file.id))) continue;
        const source = sourceOf(`file${file.ext ?? ''}`, file.mime);
        if (!source || !current.rules[source.rule].sources.includes(source.format)) continue;
        await jobs().create({
          state: 'queued',
          origin: 'library',
          rule: source.rule,
          fromFormat: source.format,
          toFormat: current.rules[source.rule].target,
          fileId: Number(file.id),
          fileName: file.name,
          sourceHash: file.hash,
          sizeBefore: Number(file.sizeInBytes ?? Math.round(Number(file.size) * 1000)),
        });
        queued++;
      }
      if (queued) this.kick();
      return queued;
    },

    /** Approves a conversion priced above the limit: it goes ahead and is swapped when done. */
    async approve(job: Job): Promise<void> {
      if (job.state !== 'approval' || !job.conversionId)
        throw new ConverterStudioError('invalidRequest', 'Nothing to approve.');
      const api = await client();
      try {
        await api.confirm(job.conversionId);
      } catch (thrown) {
        const error = asConverterStudioError(thrown);
        await noteFailure(error);
        throw error;
      }
      await jobs().update(job.id, { state: 'waiting', nextCheckAt: null });
      this.kick();
    },

    /** Starts a failed or canceled conversion again, from the stored file. */
    async retry(job: Job): Promise<void> {
      if (!['failed', 'canceled'].includes(job.state) || job.fileId === null)
        throw new ConverterStudioError('invalidRequest', 'Nothing to retry.');
      const file = await library().find(job.fileId);
      if (!file) throw new ConverterStudioError('fileMissing', 'The file is gone.');
      const source = sourceOf(`file${file.ext ?? ''}`, file.mime);
      if (!source || source.format !== job.fromFormat)
        throw new ConverterStudioError('fileChanged', 'The file is no longer the same.');
      await jobs().update(job.id, {
        state: 'queued',
        conversionId: null,
        errorCode: null,
        credits: null,
        sourceHash: file.hash,
        nextCheckAt: null,
        finishedAt: null,
      });
      this.kick();
    },

    async cancel(job: Job): Promise<void> {
      if (!(await jobs().claim(job.id, ['queued', 'approval'], { state: 'canceled' })))
        throw new ConverterStudioError('invalidRequest', 'This conversion cannot be canceled now.');
    },

    /** Converts one claimed job (`converting`) of a stored file, and swaps it in. */
    async run(job: Job, waitMs = BACKGROUND_WAIT_MS): Promise<void> {
      const directory = await mkdtemp(join(tmpdir(), 'converter-studio-'));
      let conversionId = job.conversionId;
      try {
        const current = await settings().get();
        const file = job.fileId === null ? null : await library().find(job.fileId);
        if (!file) throw new ConverterStudioError('fileMissing', 'The file is gone.');
        if (job.sourceHash && file.hash !== job.sourceHash)
          throw new ConverterStudioError('fileChanged', 'The file was replaced.');
        const source = sourceOf(`file${file.ext ?? ''}`, file.mime);
        if (!source) throw new ConverterStudioError('unsupportedConversion', 'Unknown format.');
        const to = job.toFormat as TargetFormat;
        const api = await client();
        let view: ConversionView;
        if (conversionId) {
          view = await api.status(conversionId);
        } else {
          const blocked = await blocker();
          if (blocked) {
            // Back in the queue: it starts once the pause is over.
            await jobs().update(job.id, { state: 'queued' });
            return;
          }
          const path = await library().readToTemp(file, directory);
          view = await api.start({
            path,
            fileName: sourceFileName(file.name, source),
            to,
            options: conversionOptions(source.rule, current),
            maxCredits: current.maxCredits,
          });
          conversionId = view.id;
          await jobs().update(job.id, {
            conversionId,
            credits: view.credits,
            sourceHash: file.hash,
          });
        }
        view = await api.waitUntil(view, Date.now() + waitMs);
        if (view.status === 'done') {
          const name = convertedName(file.name, source, to);
          const result = await fetchResult(
            api,
            view,
            directory,
            storageFileName(file.name, source, to),
            to,
          );
          const keep =
            job.origin === 'library'
              ? current.keepOriginals.library
              : current.keepOriginals.uploads;
          const { originalFileId } = await library().replaceWithConverted(
            file,
            { ...result, name },
            keep,
          );
          await jobs().update(job.id, {
            state: 'done',
            credits: view.credits,
            sizeAfter: result.size,
            originalFileId,
            errorCode: null,
            finishedAt: new Date() as never,
          });
          strapi.log.info(
            `[converter-studio] ${file.name} was converted to ${to.toUpperCase()} (${view.credits === 1 ? '1 credit' : `${view.credits ?? '?'} credits`}).`,
          );
          return;
        }
        if (view.status === 'quoted') {
          await jobs().update(job.id, { state: 'approval', credits: view.credits });
          return;
        }
        if (['failed', 'expired', 'canceled'].includes(view.status)) throw errorOf(view);
        await jobs().update(job.id, {
          state: 'waiting',
          credits: view.credits,
          nextCheckAt: new Date(Date.now() + TICK_MS) as never,
        });
      } catch (thrown) {
        const error = asConverterStudioError(thrown);
        if (error.code === 'unknown') strapi.log.error(error);
        await noteFailure(error);
        const later = new Date(Date.now() + 60_000) as never;
        if (error.kind === 'transient' && conversionId) {
          // Converter Studio is busy or unreachable: ask again later.
          await jobs().update(job.id, { state: 'waiting', nextCheckAt: later });
        } else if (!conversionId && (error.kind === 'transient' || error.kind === 'credits')) {
          // Not started: back in the queue, it starts once Converter Studio answers again or
          // once the account has credits.
          await jobs().update(job.id, { state: 'queued', nextCheckAt: later });
        } else {
          await jobs().fail(job.id, error.code);
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },

    /** One round of the worker: recover lost jobs, follow waiting ones, start queued ones. */
    async tick(): Promise<void> {
      for (const job of await jobs().stale(STALE_MS)) {
        // An upload whose request was cut off: nothing was stored to convert. Otherwise follow a
        // conversion Converter Studio has started, or queue the file again.
        const next = job.fileId === null ? null : job.conversionId ? 'waiting' : 'queued';
        await jobs().claim(
          job.id,
          'converting',
          next ? { state: next } : { state: 'failed', errorCode: 'interrupted' },
        );
      }
      const work: [Job, number][] = [];
      for (const job of await jobs().due('waiting', 20))
        if (await jobs().claim(job.id, 'waiting', { state: 'converting' }))
          work.push([job, RECHECK_WAIT_MS]);
      if (!(await blocker()))
        for (const job of await jobs().due('queued', CONCURRENCY * 4))
          if (await jobs().claim(job.id, 'queued', { state: 'converting' }))
            work.push([job, BACKGROUND_WAIT_MS]);
      // A few at a time; each one is bounded by its wait. Jobs not reached before the server
      // stops go back to where they were.
      for (let index = 0; index < work.length; index += CONCURRENCY) {
        const batch = work.slice(index, index + CONCURRENCY);
        if (stopped)
          for (const [job] of batch) await jobs().claim(job.id, 'converting', { state: job.state });
        else await Promise.all(batch.map(([job, waitMs]) => this.run(job, waitMs)));
      }
    },

    /** Runs a round now (or right after the current one), without waiting for it. */
    kick(): void {
      if (stopped || !timer) return;
      setTimeout(() => void this.safeTick(), 50).unref();
    },

    async safeTick(): Promise<void> {
      if (ticking) return ticking;
      ticking = this.tick()
        .catch((error: unknown) => {
          strapi.log.error('[converter-studio] The background conversions failed.');
          strapi.log.error(error);
        })
        .finally(() => {
          ticking = null;
        });
      return ticking;
    },

    start(): void {
      if (timer) return;
      stopped = false;
      timer = setInterval(() => void this.safeTick(), TICK_MS);
      timer.unref();
      this.kick();
    },

    stop(): void {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },

    /** Reasons a conversion would not start now, as an error code. */
    async blocked(): Promise<ErrorCode | null> {
      return (await blocker())?.code ?? null;
    },

    noteFailure,
  };
};

export type EngineService = ReturnType<typeof engineService>;
export default engineService;
