import { isFetchError, useFetchClient } from '@strapi/strapi/admin';
import { useCallback, useMemo } from 'react';
import { useIntl } from 'react-intl';
import { PLUGIN_ID } from './pluginId';

/** What the plugin's admin routes answer (see server/src/controllers). */

export type RuleId = 'image' | 'video' | 'document' | 'audio';
export const RULE_IDS: RuleId[] = ['image', 'video', 'document', 'audio'];

export interface Settings {
  uploads: { admin: boolean; contentApi: boolean };
  rules: {
    image: {
      onUpload: boolean;
      sources: string[];
      target: 'jpg' | 'webp';
      quality: 'high' | 'balanced' | 'small';
      longSide: '2560' | '1920' | '1280' | null;
      keepMetadata: boolean;
    };
    video: {
      onUpload: boolean;
      sources: string[];
      target: 'mp4';
      quality: 'high' | 'balanced' | 'small';
      height: '1080' | '720' | '480' | null;
    };
    document: { onUpload: boolean; sources: string[]; target: 'pdf' };
    audio: {
      onUpload: boolean;
      sources: string[];
      target: 'mp3';
      bitrate: '128' | '192' | '256' | '320';
    };
  };
  maxCredits: number;
  uploadWaitSeconds: number;
  onFailure: 'keep' | 'refuse';
  keepOriginals: { library: boolean; uploads: boolean };
}

export interface KeyState {
  source: 'config' | 'saved' | 'none';
  hint: string | null;
  problem: 'storedKeyUnreadable' | null;
  encryption: 'encryptionKey' | 'appKeys' | null;
}

export interface SettingsPayload {
  settings: Settings;
  defaults: Settings;
  key: KeyState;
  apiUrl: string;
  catalogue: {
    sources: Record<RuleId, Record<string, string[]>>;
    targets: Record<RuleId, string[]>;
  };
}

export interface Account {
  plan: string;
  credits: number;
  allowance: { used: number; limit: number; per: 'day' | 'month' } | null;
  packs: number;
  renewsAt: string | null;
}

export type JobState =
  'queued' | 'converting' | 'waiting' | 'approval' | 'done' | 'failed' | 'canceled';

export interface Status {
  key: KeyState;
  account: Account | null;
  accountError: string | null;
  accountErrorText: string | null;
  pause: { code: string; until: string } | null;
  blocked: string | null;
  blockedText: string | null;
  counts: Record<JobState, number>;
}

export interface Job {
  id: number;
  state: JobState;
  origin: 'upload' | 'library';
  rule: RuleId;
  from: string;
  to: string;
  fileId: number | null;
  fileName: string | null;
  originalFileId: number | null;
  credits: number | null;
  errorCode: string | null;
  error: string | null;
  sizeBefore: number | null;
  sizeAfter: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface LibraryFile {
  id: number;
  name: string;
  ext: string | null;
  mime: string;
  sizeInBytes: number;
  url: string;
  folderPath: string;
  createdAt: string | null;
  rule: RuleId;
  target: string;
  latest: Job | null;
}

export interface Page<T> {
  results: T[];
  pagination: { page: number; pageSize: number; total: number; pageCount: number };
}

/** Requests to the plugin's admin routes (one stable object per component). */
export function useApi() {
  const client = useFetchClient();
  return useMemo(() => {
    const base = `/${PLUGIN_ID}`;
    return {
      get: async <T>(path: string) => (await client.get<T>(`${base}${path}`)).data,
      post: async <T>(path: string, body?: unknown) =>
        (await client.post<T>(`${base}${path}`, body)).data,
      put: async <T>(path: string, body?: unknown) =>
        (await client.put<T>(`${base}${path}`, body)).data,
    };
  }, [client]);
}

/** A request stopped because its page was left: nothing to report. */
export function isAbort(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return true;
  return isFetchError(error) && /abort/i.test(error.message);
}

/** The message of a failed request, as the server worded it. */
export function errorMessage(error: unknown, fallback: string): string {
  if (isFetchError(error)) {
    const data = error.response?.data as { error?: { message?: unknown } } | undefined;
    if (typeof data?.error?.message === 'string' && data.error.message) return data.error.message;
  }
  return fallback;
}

/** `t('key', 'Default text', { values })`: the plugin's translations (translations/en.json). */
export function useT() {
  const { formatMessage, formatNumber, formatDate } = useIntl();
  const t = useCallback(
    (id: string, defaultMessage: string, values?: Record<string, string | number>) =>
      formatMessage({ id: `${PLUGIN_ID}.${id}`, defaultMessage }, values),
    [formatMessage],
  );
  return { t, formatNumber, formatDate };
}

/** "12.3 MB" */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '–';
  if (bytes < 1000) return `${bytes} B`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}
