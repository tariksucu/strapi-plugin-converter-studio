import type { Core } from '@strapi/strapi';
import { createWriteStream } from 'node:fs';
import { copyFile, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ConverterStudioError } from '../lib/errors';
import { extensionsOf, RULE_IDS, type RuleId } from '../lib/formats';
import { FILE_UID, FOLDER_UID, ORIGINALS_FOLDER_NAME, PLUGIN_ID } from '../lib/ids';
import type { Settings } from '../lib/settings';
import type { SettingsService } from './settings';
import type { JobsService, Job } from './jobs';

/** A row of `plugin::upload.file`, as far as the plugin reads it. */
export interface StoredFile {
  id: number;
  name: string;
  hash: string;
  ext: string | null;
  mime: string;
  size: number;
  sizeInBytes?: number | null;
  url: string;
  provider: string;
  folderPath?: string;
  folder?: { id: number } | null;
  createdAt?: string;
  [key: string]: unknown;
}

/** A file that goes through Strapi's upload service as if it had been uploaded. */
export interface LocalFile {
  filepath: string;
  originalFilename: string;
  mimetype: string;
  size: number;
  detectedMimeType?: string;
}

export type RawUpload = (
  args: { data: Record<string, unknown>; files: LocalFile | LocalFile[] },
  opts?: Record<string, unknown>,
) => Promise<StoredFile[]>;

/**
 * Everything that says where a file's bytes are and what they are. Swapping these between two
 * rows swaps the files while ids, names' owners, captions, folders and relations stay put.
 */
const STORAGE_FIELDS = [
  'hash',
  'ext',
  'mime',
  'size',
  'sizeInBytes',
  'url',
  'previewUrl',
  'width',
  'height',
  'formats',
  'provider',
  'provider_metadata',
] as const;

const pick = (row: Record<string, unknown>) =>
  Object.fromEntries(
    STORAGE_FIELDS.filter((field) => field in row).map((field) => [field, row[field] ?? null]),
  );

/** The latest raw (not converting) upload function, set when the plugin wraps Strapi's. */
let rawUpload: RawUpload | null = null;
export function setRawUpload(upload: RawUpload): void {
  rawUpload = upload;
}

type FolderRow = { id: number; path: string };

/** What the plugin uses of the upload plugin's own services. */
type UploadServices = {
  upload: {
    remove: (file: StoredFile) => Promise<unknown>;
    updateFileInfo: (id: number, info: { name?: string }) => Promise<StoredFile>;
  };
  folder: { create: (data: { name: string; parent: null }) => Promise<FolderRow> };
  file: { signFileUrls: (file: StoredFile) => Promise<StoredFile> };
};

const libraryService = ({ strapi }: { strapi: Core.Strapi }) => {
  const files = () => strapi.db.query(FILE_UID);
  const plugin = () => strapi.plugin(PLUGIN_ID);
  const settings = () => plugin().service<SettingsService>('settings');
  const jobs = () => plugin().service<JobsService>('jobs');
  const uploadPlugin = <K extends keyof UploadServices>(name: K) =>
    strapi.plugin('upload').service<UploadServices[K]>(name);
  const upload = () => uploadPlugin('upload');
  const findFolder = async (where: Record<string, unknown>) =>
    (await strapi.db.query(FOLDER_UID).findOne({ where })) as FolderRow | null;

  return {
    async find(id: number): Promise<StoredFile | null> {
      return (await files().findOne({ where: { id }, populate: ['folder'] })) as StoredFile | null;
    },

    /** The folder that keeps originals, made at the root of the Media Library when missing. */
    async originalsFolder(): Promise<{ id: number; path: string }> {
      const knownId = await settings().originalsFolderId();
      let folder = knownId ? await findFolder({ id: knownId }) : null;
      folder ??= await findFolder({
        name: ORIGINALS_FOLDER_NAME,
        parent: { id: { $null: true } },
      });
      folder ??= await uploadPlugin('folder').create({ name: ORIGINALS_FOLDER_NAME, parent: null });
      const id = Number(folder.id);
      if (id !== knownId) await settings().setOriginalsFolderId(id);
      return { id, path: String(folder.path) };
    },

    /** Copies a stored file's bytes to `directory`; the copy's path. */
    async readToTemp(file: StoredFile, directory: string): Promise<string> {
      const destination = join(
        directory,
        `source${(file.ext ?? '').replace(/[^.A-Za-z0-9]/g, '')}`,
      );
      try {
        if (file.url.startsWith('/')) {
          // The local provider: the file is in the public folder, at its URL's path.
          const root = resolve(strapi.dirs.static.public);
          const path = resolve(
            root,
            `.${decodeURIComponent(new URL(file.url, 'http://x').pathname)}`,
          );
          if (!path.startsWith(root + sep)) throw new Error('outside the public folder');
          await copyFile(path, destination);
        } else {
          // Other providers (S3, R2…): the file's URL, signed when the bucket is private.
          const signed = await uploadPlugin('file').signFileUrls(file);
          const url = new URL(signed.url);
          if (!/^https?:$/.test(url.protocol)) throw new Error('not an http(s) URL');
          const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
          if (!response.ok || !response.body) throw new Error(`answered ${response.status}`);
          await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
        }
        if ((await stat(destination)).size === 0) throw new Error('empty');
      } catch (cause) {
        throw new ConverterStudioError('sourceUnreadable', 'The file could not be read.', {
          cause,
        });
      }
      return destination;
    },

    /**
     * Puts a converted file in place of a stored one: same id, so every entry, relation and
     * link that uses the file shows the converted one. Strapi's upload service stores the
     * converted file (with its thumbnails and responsive formats) as a new row first; the two
     * rows then swap their storage fields, so the new row holds the original. It is kept in the
     * originals folder, or deleted with its files.
     */
    async replaceWithConverted(
      file: StoredFile,
      converted: LocalFile & { name: string },
      keepOriginal: boolean,
    ): Promise<{ originalFileId: number | null }> {
      if (!rawUpload)
        throw new ConverterStudioError('storageFailed', 'The upload service is missing.');
      const sizeLimit = strapi.config.get('plugin::upload.sizeLimit');
      if (typeof sizeLimit === 'number' && converted.size > sizeLimit)
        throw new ConverterStudioError('resultTooLarge', 'The converted file is too large.');
      const folder = keepOriginal ? await this.originalsFolder() : null;
      let created: StoredFile;
      try {
        [created] = await rawUpload({
          data: { fileInfo: { name: converted.name, folder: folder?.id ?? null } },
          files: { ...converted, detectedMimeType: converted.mimetype },
        });
      } catch (cause) {
        throw new ConverterStudioError('storageFailed', 'The converted file was not stored.', {
          cause,
        });
      }
      const current = await this.find(file.id);
      if (!current || current.hash !== file.hash) {
        await upload().remove(created);
        throw new ConverterStudioError(
          current ? 'fileChanged' : 'fileMissing',
          'The file changed while it was being converted.',
        );
      }
      await files().update({
        where: { id: current.id },
        data: { ...pick(created), name: converted.name },
      });
      await files().update({
        where: { id: created.id },
        data: { ...pick(current), name: current.name },
      });
      // Through the upload service, so `media.update` webhooks and audit logs see the change.
      await upload().updateFileInfo(current.id, { name: converted.name });
      if (keepOriginal) return { originalFileId: created.id };
      const original = await this.find(created.id);
      if (original) await upload().remove(original);
      return { originalFileId: null };
    },

    /**
     * Files of the Media Library that a rule converts (its source formats), newest first, with
     * each file's latest conversion. The plugin's originals are left out.
     */
    async candidates(
      current: Settings,
      options: { rule: RuleId | null; page: number; pageSize: number },
    ): Promise<{
      results: (StoredFile & { rule: RuleId; latest: Job | null })[];
      pagination: { page: number; pageSize: number; total: number; pageCount: number };
    }> {
      const rules = options.rule ? [options.rule] : [...RULE_IDS];
      const extensions = rules.flatMap((rule) =>
        extensionsOf(rule, current.rules[rule].sources).map((extension) => ({ rule, extension })),
      );
      const empty = {
        results: [],
        pagination: { page: options.page, pageSize: options.pageSize, total: 0, pageCount: 0 },
      };
      if (!extensions.length) return empty;
      const folderId = await settings().originalsFolderId();
      const folder = folderId ? await findFolder({ id: folderId }) : null;
      const where = {
        $and: [
          { $or: extensions.map(({ extension }) => ({ ext: { $eqi: `.${extension}` } })) },
          ...(folder ? [{ folderPath: { $ne: String(folder.path) } }] : []),
        ],
      };
      const [found, total] = await Promise.all([
        files().findMany({
          where,
          orderBy: { id: 'desc' },
          offset: (options.page - 1) * options.pageSize,
          limit: options.pageSize,
          populate: ['folder'],
        }),
        files().count({ where }),
      ]);
      const rows = found as StoredFile[];
      const ids = rows.map((row) => Number(row.id));
      const [latest, originals] = await Promise.all([
        jobs().latestByFile(ids),
        jobs().originalFileIds(ids),
      ]);
      const results = rows
        .filter((row) => !originals.has(Number(row.id)))
        .map((row) => {
          const extension = (row.ext ?? '').replace(/^\./, '').toLowerCase();
          const rule = extensions.find((entry) => entry.extension === extension)?.rule ?? rules[0];
          return { ...row, rule, latest: latest.get(Number(row.id)) ?? null };
        });
      return {
        results,
        pagination: {
          page: options.page,
          pageSize: options.pageSize,
          total,
          pageCount: Math.ceil(total / options.pageSize),
        },
      };
    },
  };
};

export type LibraryService = ReturnType<typeof libraryService>;
export default libraryService;
