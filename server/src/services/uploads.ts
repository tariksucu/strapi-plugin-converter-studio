import type { Core } from '@strapi/strapi';
import { errors } from '@strapi/utils';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ERROR_TEXT } from '../lib/errors';
import { PLUGIN_ID } from '../lib/ids';
import { planFor, type Plan, type Settings } from '../lib/settings';
import type { EngineService, UploadOutcome } from './engine';
import type { JobsService } from './jobs';
import {
  setRawUpload,
  type LibraryService,
  type LocalFile,
  type RawUpload,
  type StoredFile,
} from './library';
import type { SettingsService } from './settings';

/**
 * Converts uploads before Strapi stores them, by wrapping the upload service's `upload` and
 * `replace` (what the Media Library, the Content API and GraphQL all call). Strapi then stores
 * the converted file as if it had been uploaded: optimised, with thumbnails and responsive
 * formats when it is an image. Uploads made by code (imports, seeds, migrations) are not
 * converted, so installing the plugin never spends credits on its own.
 */

/** A file as Strapi's body parser (formidable) hands it to the upload service. */
export interface IncomingFile {
  filepath: string;
  originalFilename?: string | null;
  mimetype?: string | null;
  size: number;
  detectedMimeType?: string;
  [key: string]: unknown;
}

export type FileInfo = Record<string, unknown> | undefined;
export type UploadArgs = { data?: Record<string, unknown>; files: IncomingFile | IncomingFile[] };
export type ReplaceArgs = { data?: Record<string, unknown>; file: IncomingFile };
export type UploadService = {
  upload: (args: UploadArgs, opts?: Record<string, unknown>) => Promise<StoredFile[]>;
  replace: (
    id: number | string,
    args: ReplaceArgs,
    opts?: Record<string, unknown>,
  ) => Promise<StoredFile>;
};

/** Strapi's service registry, as far as the plugin uses it. */
type ServiceRegistry = {
  extend: (uid: string, extend: (service: unknown) => unknown) => unknown;
};

type Origin = 'admin' | 'contentApi';

/**
 * Larger uploads are stored as they are and converted in the background: sending them to
 * Converter Studio could take longer than an editor (or a proxy) waits for an upload.
 */
export const INLINE_MAX_BYTES = 100 * 1024 * 1024;

/** Where the current request comes from: the admin panel, the Content API, or no request. */
export function requestOrigin(strapi: Core.Strapi): Origin | null {
  const ctx = strapi.requestContext.get() as
    | { state?: { route?: { info?: { type?: string } }; auth?: { strategy?: { name?: string } } } }
    | undefined;
  if (!ctx) return null;
  const type = ctx.state?.route?.info?.type;
  if (type === 'admin') return 'admin';
  if (type === 'content-api') return 'contentApi';
  return ctx.state?.auth?.strategy?.name === 'admin' ? 'admin' : null;
}

const asArray = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

/** The words an editor sees when an upload is refused. */
function refusal(name: string, outcome: Extract<UploadOutcome, { kind: 'failed' }>): string {
  return `${name} could not be converted by Converter Studio: ${ERROR_TEXT[outcome.error.code]} The file was not uploaded.`;
}

const uploadsService = ({ strapi }: { strapi: Core.Strapi }) => {
  const plugin = () => strapi.plugin(PLUGIN_ID);
  const settings = () => plugin().service<SettingsService>('settings');
  const engine = () => plugin().service<EngineService>('engine');
  const jobs = () => plugin().service<JobsService>('jobs');
  const library = () => plugin().service<LibraryService>('library');

  /**
   * Converts the files that have a plan; then `store` stores the files (converted ones in
   * place of their originals) and the jobs are linked to the stored rows.
   */
  async function convertThenStore(
    files: IncomingFile[],
    infos: FileInfo[],
    current: Settings,
    plans: (Plan | null)[],
    store: (files: (IncomingFile | LocalFile)[], infos: FileInfo[]) => Promise<StoredFile[]>,
    original: RawUpload,
  ): Promise<StoredFile[]> {
    const directory = await mkdtemp(join(tmpdir(), 'converter-studio-'));
    try {
      const outcomes: (UploadOutcome | null)[] = [];
      for (const [index, file] of files.entries()) {
        const plan = plans[index];
        const storageName = file.originalFilename ?? 'file';
        const info = infos[index];
        const name = typeof info?.name === 'string' && info.name ? info.name : storageName;
        const upload = { path: file.filepath, storageName, name, size: file.size };
        if (!plan) outcomes.push(null);
        else if (file.size > INLINE_MAX_BYTES)
          outcomes.push(await engine().deferUpload(upload, plan));
        else
          outcomes.push(
            await engine().convertUpload(
              upload,
              plan,
              current,
              await mkdtemp(join(directory, 'f')),
            ),
          );
      }

      const refused = outcomes.findIndex((outcome) => outcome?.kind === 'failed');
      if (current.onFailure === 'refuse' && refused !== -1) {
        const outcome = outcomes[refused] as Extract<UploadOutcome, { kind: 'failed' }>;
        throw new errors.ApplicationError(
          refusal(files[refused].originalFilename ?? 'The file', outcome),
        );
      }

      // New objects: the request's own file objects stay as they are, so Strapi's body parser
      // still deletes its temporary files after the request.
      const nextFiles = files.map((file, index) => {
        const outcome = outcomes[index];
        return outcome?.kind === 'converted'
          ? { ...outcome.file, detectedMimeType: outcome.file.mimetype }
          : file;
      });
      const nextInfos = infos.map((info, index) => {
        const outcome = outcomes[index];
        return outcome?.kind === 'converted' && info ? { ...info, name: outcome.name } : info;
      });

      let stored: StoredFile[];
      try {
        stored = await store(nextFiles, nextInfos);
      } catch (error) {
        for (const outcome of outcomes)
          if (outcome && outcome.kind !== 'failed')
            await jobs().fail(outcome.jobId, 'storageFailed');
        throw error;
      }

      for (const [index, outcome] of outcomes.entries()) {
        if (!outcome) continue;
        await engine().linkUpload(outcome, stored[index]);
        if (outcome.kind === 'converted' && current.keepOriginals.uploads)
          await keepOriginal(files[index], infos[index], outcome.jobId, original);
      }
      return stored;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  /** Stores an upload's original in the originals folder (when the settings say so). */
  async function keepOriginal(
    file: IncomingFile,
    info: FileInfo,
    jobId: number,
    original: RawUpload,
  ): Promise<void> {
    try {
      const folder = await library().originalsFolder();
      const name = file.originalFilename ?? 'file';
      const [row] = await original({
        data: {
          fileInfo: {
            name: typeof info?.name === 'string' && info.name ? info.name : name,
            folder: folder.id,
          },
        },
        files: {
          filepath: file.filepath,
          originalFilename: name,
          mimetype: file.mimetype ?? 'application/octet-stream',
          size: file.size,
          ...(file.detectedMimeType ? { detectedMimeType: file.detectedMimeType } : {}),
        },
      });
      await jobs().update(jobId, { originalFileId: Number(row.id) });
    } catch (error) {
      strapi.log.warn('[converter-studio] The original of a converted upload was not kept.');
      strapi.log.warn(error);
    }
  }

  return {
    /** What to do with each file of an upload: null when nothing is converted. */
    async plans(
      files: IncomingFile[],
    ): Promise<{ current: Settings; plans: (Plan | null)[] } | null> {
      const origin = requestOrigin(strapi);
      if (!origin) return null;
      const current = await settings().get();
      if (!current.uploads[origin]) return null;
      const plans = files.map((file) =>
        planFor(file.originalFilename ?? '', file.mimetype, current, 'upload'),
      );
      return plans.some(Boolean) ? { current, plans } : null;
    },

    async upload(service: UploadService, args: UploadArgs, opts?: Record<string, unknown>) {
      const files = asArray(args.files);
      const planned = await this.plans(files);
      if (!planned) return service.upload(args, opts);
      const rawInfo = args.data?.fileInfo as FileInfo | FileInfo[];
      const infos = files.map((_, index) =>
        Array.isArray(rawInfo) ? rawInfo[index] : index === 0 ? rawInfo : undefined,
      );
      const original: RawUpload = (a, o) => service.upload(a as UploadArgs, o);
      return convertThenStore(
        files,
        infos,
        planned.current,
        planned.plans,
        (nextFiles, nextInfos) =>
          service.upload(
            {
              data: {
                ...args.data,
                ...(rawInfo === undefined
                  ? {}
                  : { fileInfo: Array.isArray(rawInfo) ? nextInfos : nextInfos[0] }),
              },
              files: (Array.isArray(args.files) ? nextFiles : nextFiles[0]) as IncomingFile,
            },
            opts,
          ),
        original,
      );
    },

    async replace(
      service: UploadService,
      id: number | string,
      args: ReplaceArgs,
      opts?: Record<string, unknown>,
    ) {
      const planned = await this.plans([args.file]);
      if (!planned) return service.replace(id, args, opts);
      const rawInfo = args.data?.fileInfo as FileInfo;
      const original: RawUpload = (a, o) => service.upload(a as UploadArgs, o);
      const [stored] = await convertThenStore(
        [args.file],
        [rawInfo],
        planned.current,
        planned.plans,
        async ([file], [info]) => [
          await service.replace(
            id,
            {
              data: { ...args.data, ...(rawInfo === undefined ? {} : { fileInfo: info }) },
              file: file as IncomingFile,
            },
            opts,
          ),
        ],
        original,
      );
      return stored;
    },
  };
};

/**
 * Wraps Strapi's upload service (in the plugin's register phase). The wrapped functions ask
 * this plugin's `uploads` service what to do, so the settings apply as soon as they are saved.
 */
export function installUploadHook(strapi: Core.Strapi): void {
  if (!strapi.plugin('upload')) {
    strapi.log.warn('[converter-studio] The upload plugin is not enabled: nothing to convert.');
    return;
  }
  const registry = strapi.get<ServiceRegistry>('services');
  registry.extend('plugin::upload.upload', (current: unknown) => {
    const service = current as UploadService & Record<string, unknown>;
    const raw: UploadService = { upload: service.upload, replace: service.replace };
    setRawUpload((args, opts) => raw.upload(args as UploadArgs, opts));
    const hook = () => strapi.plugin(PLUGIN_ID).service<UploadsService>('uploads');
    return {
      ...service,
      upload: (args: UploadArgs, opts?: Record<string, unknown>) => hook().upload(raw, args, opts),
      replace: (id: number | string, args: ReplaceArgs, opts?: Record<string, unknown>) =>
        hook().replace(raw, id, args, opts),
    };
  });
}

export type UploadsService = ReturnType<typeof uploadsService>;
export default uploadsService;
