import type { Core } from '@strapi/strapi';
import type { ErrorCode } from '../lib/errors';
import { CONVERSION_UID } from '../lib/ids';

/** One file converted, or being converted: the plugin's own records (`converter_studio_conversions`). */

export const JOB_STATES = [
  /** Waits for the background worker to start it (files converted from the Media Library). */
  'queued',
  /** Being uploaded, converted or swapped by a server right now. */
  'converting',
  /** Converter Studio is still working on it; the worker asks again and swaps it when done. */
  'waiting',
  /** Priced above the credit limit: waits for an administrator to approve it. */
  'approval',
  'done',
  'failed',
  'canceled',
] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface Job {
  id: number;
  state: JobState;
  origin: 'upload' | 'library';
  rule: string;
  fromFormat: string;
  toFormat: string;
  fileId: number | null;
  fileName: string | null;
  sourceHash: string | null;
  originalFileId: number | null;
  conversionId: string | null;
  credits: number | null;
  errorCode: ErrorCode | null;
  sizeBefore: number | null;
  sizeAfter: number | null;
  nextCheckAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type JobInput = Partial<Omit<Job, 'id' | 'createdAt' | 'updatedAt'>>;

/** States in which a file has a conversion going on (it is not offered again). */
export const ACTIVE_STATES: readonly JobState[] = ['queued', 'converting', 'waiting', 'approval'];

const toNumber = (value: unknown): number | null =>
  value === null || value === undefined || value === '' ? null : Number(value);

function toJob(row: Record<string, unknown>): Job {
  return {
    ...(row as unknown as Job),
    id: Number(row.id),
    fileId: toNumber(row.fileId),
    originalFileId: toNumber(row.originalFileId),
    credits: toNumber(row.credits),
    sizeBefore: toNumber(row.sizeBefore),
    sizeAfter: toNumber(row.sizeAfter),
  };
}

type Row = Record<string, unknown>;

const jobsService = ({ strapi }: { strapi: Core.Strapi }) => {
  const query = () => strapi.db.query(CONVERSION_UID);
  const findRows = async (params: Parameters<ReturnType<typeof query>['findMany']>[0]) =>
    (await query().findMany(params)) as Row[];

  return {
    async create(data: JobInput): Promise<Job> {
      return toJob((await query().create({ data })) as Row);
    },

    async get(id: number): Promise<Job | null> {
      const row = (await query().findOne({ where: { id } })) as Row | null;
      return row ? toJob(row) : null;
    },

    async update(id: number, data: JobInput): Promise<Job | null> {
      const row = (await query().update({ where: { id }, data })) as Row | null;
      return row ? toJob(row) : null;
    },

    /**
     * Moves a job from one state to another only if it still is in `from`: the server that
     * succeeds owns it (several Strapi servers can share a database).
     */
    async claim(
      id: number,
      from: JobState | readonly JobState[],
      data: JobInput,
    ): Promise<boolean> {
      const states = Array.isArray(from) ? from : [from];
      const { count } = await query().updateMany({
        where: { id, state: { $in: states } },
        data,
      });
      return count === 1;
    },

    async fail(id: number, code: ErrorCode, data: JobInput = {}): Promise<void> {
      await query().update({
        where: { id },
        data: { ...data, state: 'failed', errorCode: code, finishedAt: new Date() as never },
      });
    },

    async list(options: {
      states?: readonly JobState[];
      page: number;
      pageSize: number;
    }): Promise<{ results: Job[]; total: number }> {
      const where = options.states?.length ? { state: { $in: options.states } } : {};
      const [rows, total] = await Promise.all([
        findRows({
          where,
          orderBy: { id: 'desc' },
          offset: (options.page - 1) * options.pageSize,
          limit: options.pageSize,
        }),
        query().count({ where }),
      ]);
      return { results: rows.map(toJob), total };
    },

    /** Jobs the worker may pick up now (`nextCheckAt` passed). */
    async due(state: 'waiting' | 'queued', limit: number): Promise<Job[]> {
      const where = {
        state,
        fileId: { $notNull: true },
        $or: [{ nextCheckAt: { $null: true } }, { nextCheckAt: { $lte: new Date() } }],
      };
      const rows = await findRows({ where, orderBy: { id: 'asc' }, limit });
      return rows.map(toJob);
    },

    /** Jobs left `converting` for longer than `olderThanMs` (their server stopped). */
    async stale(olderThanMs: number): Promise<Job[]> {
      const rows = await findRows({
        where: { state: 'converting', updatedAt: { $lt: new Date(Date.now() - olderThanMs) } },
        limit: 100,
      });
      return rows.map(toJob);
    },

    /** The latest job of each file. */
    async latestByFile(fileIds: number[]): Promise<Map<number, Job>> {
      const latest = new Map<number, Job>();
      if (!fileIds.length) return latest;
      const rows = await findRows({
        where: { fileId: { $in: fileIds } },
        orderBy: { id: 'desc' },
      });
      for (const job of rows.map(toJob))
        if (job.fileId !== null && !latest.has(job.fileId)) latest.set(job.fileId, job);
      return latest;
    },

    /** Files with a conversion going on, out of `fileIds`. */
    async activeFileIds(fileIds: number[]): Promise<Set<number>> {
      if (!fileIds.length) return new Set();
      const rows = await findRows({
        where: { fileId: { $in: fileIds }, state: { $in: ACTIVE_STATES } },
        select: ['fileId'],
      });
      return new Set(rows.map((row) => Number(row.fileId)));
    },

    /** Files kept as originals by the plugin (never offered for conversion). */
    async originalFileIds(fileIds: number[]): Promise<Set<number>> {
      if (!fileIds.length) return new Set();
      const rows = await findRows({
        where: { originalFileId: { $in: fileIds } },
        select: ['originalFileId'],
      });
      return new Set(rows.map((row) => Number(row.originalFileId)));
    },

    async counts(): Promise<Record<JobState, number>> {
      const entries = await Promise.all(
        JOB_STATES.map(async (state) => [state, await query().count({ where: { state } })]),
      );
      return Object.fromEntries(entries) as Record<JobState, number>;
    },
  };
};

export type JobsService = ReturnType<typeof jobsService>;
export default jobsService;
