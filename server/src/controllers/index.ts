import type { Core } from '@strapi/strapi';
import { errors } from '@strapi/utils';
import type { AccountView } from '../lib/client';
import {
  asConverterStudioError,
  ConverterStudioError,
  ERROR_TEXT,
  type ErrorCode,
} from '../lib/errors';
import { RULE_IDS, SOURCES, TARGETS, type RuleId } from '../lib/formats';
import { PLUGIN_ID } from '../lib/ids';
import { looksLikeApiKey } from '../lib/secret';
import type { EngineService } from '../services/engine';
import { JOB_STATES, type Job, type JobState, type JobsService } from '../services/jobs';
import type { LibraryService, StoredFile } from '../services/library';
import type { SettingsService } from '../services/settings';

/** The admin panel's requests (see routes). Every answer is plain data: never the API key. */

export interface Ctx {
  request: { body?: unknown };
  query: Record<string, unknown>;
  params: Record<string, string>;
  body: unknown;
}

const services = (strapi: Core.Strapi) => {
  const plugin = strapi.plugin(PLUGIN_ID);
  return {
    settings: plugin.service<SettingsService>('settings'),
    jobs: plugin.service<JobsService>('jobs'),
    library: plugin.service<LibraryService>('library'),
    engine: plugin.service<EngineService>('engine'),
  };
};

/** A Converter Studio error as an answer the admin can show. */
function fail(error: unknown): never {
  if (error instanceof errors.ApplicationError) throw error;
  const known = asConverterStudioError(error);
  throw new errors.ApplicationError(ERROR_TEXT[known.code], { code: known.code });
}

const positive = (value: unknown, fallback: number, max: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? Math.min(number, max) : fallback;
};

const ruleParam = (value: unknown): RuleId | null =>
  typeof value === 'string' && (RULE_IDS as readonly string[]).includes(value)
    ? (value as RuleId)
    : null;

const jobView = (job: Job) => ({
  id: job.id,
  state: job.state,
  origin: job.origin,
  rule: job.rule,
  from: job.fromFormat,
  to: job.toFormat,
  fileId: job.fileId,
  fileName: job.fileName,
  originalFileId: job.originalFileId,
  credits: job.credits,
  errorCode: job.errorCode,
  error: job.errorCode ? (ERROR_TEXT[job.errorCode] ?? ERROR_TEXT.unknown) : null,
  sizeBefore: job.sizeBefore,
  sizeAfter: job.sizeAfter,
  createdAt: job.createdAt,
  finishedAt: job.finishedAt,
});

const fileView = (file: StoredFile & { rule: RuleId; latest: Job | null }, target: string) => ({
  id: file.id,
  name: file.name,
  ext: file.ext,
  mime: file.mime,
  sizeInBytes: Number(file.sizeInBytes ?? Math.round(Number(file.size) * 1000)),
  url: file.url,
  folderPath: file.folderPath ?? '/',
  createdAt: file.createdAt ?? null,
  rule: file.rule,
  target,
  latest: file.latest ? jobView(file.latest) : null,
});

async function settingsPayload(strapi: Core.Strapi) {
  const { settings } = services(strapi);
  return {
    settings: await settings.get(),
    defaults: settings.defaults(),
    key: await settings.keyState(),
    apiUrl: settings.apiUrl(),
    catalogue: { sources: SOURCES, targets: TARGETS },
  };
}

async function statusPayload(strapi: Core.Strapi, fresh: boolean) {
  const { settings, jobs, engine } = services(strapi);
  let account: AccountView | null = null;
  let accountError: ErrorCode | null = null;
  try {
    account = await settings.account(fresh);
  } catch (error) {
    accountError = asConverterStudioError(error).code;
  }
  const blocked = await engine.blocked();
  return {
    key: await settings.keyState(),
    account,
    accountError,
    accountErrorText: accountError ? ERROR_TEXT[accountError] : null,
    pause: await settings.pause(),
    blocked,
    blockedText: blocked ? ERROR_TEXT[blocked] : null,
    counts: await jobs.counts(),
  };
}

const settingsController = ({ strapi }: { strapi: Core.Strapi }) => ({
  async get(ctx: Ctx) {
    ctx.body = await settingsPayload(strapi);
  },

  async update(ctx: Ctx) {
    const { settings } = services(strapi);
    const body = (ctx.request.body ?? {}) as { settings?: unknown; apiKey?: unknown };
    if (body.apiKey !== undefined) {
      if ((await settings.keyState()).source === 'config')
        throw new errors.ValidationError(
          'The API key is set in config/plugins (an environment variable); change it there.',
        );
      if (body.apiKey === null || body.apiKey === '') {
        await settings.saveApiKey(null);
      } else {
        const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        if (!looksLikeApiKey(key))
          throw new errors.ValidationError(
            'This is not a Converter Studio API key (they start with cvs_live_).',
          );
        try {
          await settings.client(key).account();
        } catch (error) {
          const code = asConverterStudioError(error).code;
          throw new errors.ValidationError(
            code === 'invalidApiKey'
              ? 'Converter Studio does not know this API key (it may have been deleted). It was not saved.'
              : `${ERROR_TEXT[code]} The key was not saved.`,
            { code },
          );
        }
        try {
          await settings.saveApiKey(key);
        } catch (error) {
          fail(error);
        }
        await settings.setPause(null);
      }
    }
    if (body.settings !== undefined) await settings.set(body.settings);
    ctx.body = await settingsPayload(strapi);
  },
});

const statusController = ({ strapi }: { strapi: Core.Strapi }) => ({
  async get(ctx: Ctx) {
    ctx.body = await statusPayload(strapi, false);
  },

  /** Asks the account again; a pause ends when the account has credits (or the key works). */
  async refresh(ctx: Ctx) {
    const { settings, engine } = services(strapi);
    try {
      const account = await settings.account(true);
      const pause = await settings.pause();
      if (pause && (pause.code === 'invalidApiKey' || account.credits > 0)) {
        await settings.setPause(null);
        engine.kick();
      }
    } catch {
      // statusPayload says what went wrong.
    }
    ctx.body = await statusPayload(strapi, false);
  },
});

const filesController = ({ strapi }: { strapi: Core.Strapi }) => ({
  async find(ctx: Ctx) {
    const { settings, library } = services(strapi);
    const current = await settings.get();
    const page = positive(ctx.query.page, 1, 100_000);
    const pageSize = positive(ctx.query.pageSize, 20, 100);
    const { results, pagination } = await library.candidates(current, {
      rule: ruleParam(ctx.query.rule),
      page,
      pageSize,
    });
    ctx.body = {
      results: results.map((file) => fileView(file, current.rules[file.rule].target)),
      pagination,
    };
  },

  /** Queues files for conversion: `{ ids: [...] }`, or `{ all: true, rule? }` (up to 1000). */
  async convert(ctx: Ctx) {
    const { settings, library, engine } = services(strapi);
    const current = await settings.get();
    const body = (ctx.request.body ?? {}) as { ids?: unknown; all?: unknown; rule?: unknown };
    const blocked = await engine.blocked();
    if (blocked === 'notConfigured' || blocked === 'storedKeyUnreadable')
      fail(new ConverterStudioError(blocked, ''));
    let files: StoredFile[] = [];
    if (body.all === true) {
      const rule = ruleParam(body.rule);
      for (let page = 1; page <= 10; page++) {
        const { results, pagination } = await library.candidates(current, {
          rule,
          page,
          pageSize: 100,
        });
        files.push(...results);
        if (page >= pagination.pageCount) break;
      }
    } else {
      const ids = Array.isArray(body.ids) ? body.ids : [];
      if (
        !ids.length ||
        ids.length > 200 ||
        !ids.every((id) => Number.isInteger(id) && Number(id) > 0)
      )
        throw new errors.ValidationError('ids must be a list of up to 200 file ids.');
      const found = await Promise.all(ids.map((id) => library.find(Number(id))));
      files = found.filter((file): file is StoredFile => file !== null);
    }
    const queued = await engine.enqueue(files, current);
    ctx.body = { queued, blocked, blockedText: blocked ? ERROR_TEXT[blocked] : null };
  },
});

const conversionsController = ({ strapi }: { strapi: Core.Strapi }) => {
  async function load(ctx: Ctx): Promise<Job> {
    const id = Number(ctx.params.id);
    const job = Number.isInteger(id) ? await services(strapi).jobs.get(id) : null;
    if (!job) throw new errors.NotFoundError('No such conversion.');
    return job;
  }

  async function act(ctx: Ctx, action: (job: Job) => Promise<void>) {
    const job = await load(ctx);
    try {
      await action(job);
    } catch (error) {
      fail(error);
    }
    ctx.body = jobView((await services(strapi).jobs.get(job.id)) ?? job);
  }

  return {
    async find(ctx: Ctx) {
      const page = positive(ctx.query.page, 1, 100_000);
      const pageSize = positive(ctx.query.pageSize, 20, 100);
      const state = typeof ctx.query.state === 'string' ? ctx.query.state : '';
      const states: JobState[] =
        state === 'active'
          ? ['queued', 'converting', 'waiting', 'approval']
          : (JOB_STATES as readonly string[]).includes(state)
            ? [state as JobState]
            : [];
      const { results, total } = await services(strapi).jobs.list({ states, page, pageSize });
      ctx.body = {
        results: results.map(jobView),
        pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      };
    },
    approve: (ctx: Ctx) => act(ctx, (job) => services(strapi).engine.approve(job)),
    retry: (ctx: Ctx) => act(ctx, (job) => services(strapi).engine.retry(job)),
    cancel: (ctx: Ctx) => act(ctx, (job) => services(strapi).engine.cancel(job)),
  };
};

export default {
  settings: settingsController,
  status: statusController,
  files: filesController,
  conversions: conversionsController,
};
