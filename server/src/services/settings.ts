import type { Core } from '@strapi/strapi';
import { ConverterStudioClient, DEFAULT_API_URL, type AccountView } from '../lib/client';
import { ConverterStudioError, type ErrorCode } from '../lib/errors';
import { PLUGIN_ID } from '../lib/ids';
import {
  decryptSecret,
  encryptSecret,
  keyHint,
  secretMaterial,
  storedSource,
  type SecretSource,
} from '../lib/secret';
import { DEFAULT_SETTINGS, normalizeSettings, type Settings } from '../lib/settings';
import type { PluginConfig } from '../config';

/** Why conversions stopped for a while: no credits left, or a key that does not work. */
export interface Pause {
  code: ErrorCode;
  until: string;
}

export interface KeyState {
  /** Where the key comes from: config/plugins (an environment variable), the settings page, nowhere. */
  source: 'config' | 'saved' | 'none';
  /** Its first characters, never the whole key. */
  hint: string | null;
  /** A saved key that cannot be decrypted any more. */
  problem: 'storedKeyUnreadable' | null;
  /** What a key typed on the settings page would be encrypted with (null: it cannot be saved). */
  encryption: SecretSource | null;
}

/** Account answers are kept this long, so pages and uploads do not ask the API every time. */
const ACCOUNT_CACHE_MS = 30_000;

const settingsService = ({ strapi }: { strapi: Core.Strapi }) => {
  const store = strapi.store({ type: 'plugin', name: PLUGIN_ID });
  const config = () => strapi.config.get<PluginConfig>(`plugin::${PLUGIN_ID}`, {}) ?? {};
  const material = () => secretMaterial((path) => strapi.config.get(path));
  let account: { at: number; key: string; value: AccountView } | null = null;

  const configKey = () => {
    const key = config().apiKey;
    return typeof key === 'string' && key.trim() ? key.trim() : null;
  };

  async function savedKey(): Promise<{ key: string | null; unreadable: boolean }> {
    const stored: unknown = await store.get({ key: 'apiKey' });
    if (typeof stored !== 'string' || !stored) return { key: null, unreadable: false };
    const source = storedSource(stored);
    const secret = material();
    if (!source || !secret || secret.source !== source) return { key: null, unreadable: true };
    const key = decryptSecret(stored, secret);
    return key ? { key, unreadable: false } : { key: null, unreadable: true };
  }

  return {
    async get(): Promise<Settings> {
      return normalizeSettings(await store.get({ key: 'settings' }));
    },

    async set(input: unknown): Promise<Settings> {
      const settings = normalizeSettings(input, await this.get());
      await store.set({ key: 'settings', value: settings });
      return settings;
    },

    defaults(): Settings {
      return DEFAULT_SETTINGS;
    },

    apiUrl(): string {
      return (config().apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
    },

    async keyState(): Promise<KeyState> {
      const encryption = material()?.source ?? null;
      const fromConfig = configKey();
      if (fromConfig)
        return { source: 'config', hint: keyHint(fromConfig), problem: null, encryption };
      const saved = await savedKey();
      if (saved.key)
        return { source: 'saved', hint: keyHint(saved.key), problem: null, encryption };
      return {
        source: 'none',
        hint: null,
        problem: saved.unreadable ? 'storedKeyUnreadable' : null,
        encryption,
      };
    },

    /** The key to use, or a `notConfigured` / `storedKeyUnreadable` error. */
    async apiKey(): Promise<string> {
      const fromConfig = configKey();
      if (fromConfig) return fromConfig;
      const saved = await savedKey();
      if (saved.key) return saved.key;
      throw new ConverterStudioError(
        saved.unreadable ? 'storedKeyUnreadable' : 'notConfigured',
        saved.unreadable ? 'The saved API key cannot be read.' : 'No API key is set.',
      );
    },

    /** Saves a key typed on the settings page (encrypted), or removes it (null). */
    async saveApiKey(key: string | null): Promise<void> {
      account = null;
      if (key === null) {
        await store.delete({ key: 'apiKey' });
        return;
      }
      const secret = material();
      if (!secret)
        throw new ConverterStudioError(
          'notConfigured',
          'The app has no ENCRYPTION_KEY or APP_KEYS to encrypt the API key with.',
        );
      await store.set({ key: 'apiKey', value: encryptSecret(key, secret) });
    },

    client(apiKey: string): ConverterStudioClient {
      const version = strapi.config.get('info.strapi');
      return new ConverterStudioClient({
        apiKey,
        apiUrl: this.apiUrl(),
        userAgentSuffix: typeof version === 'string' ? `Strapi/${version}` : 'Strapi',
      });
    },

    /** The account behind the key in use (cached for a short while). */
    async account(fresh = false): Promise<AccountView> {
      const key = await this.apiKey();
      if (!fresh && account && account.key === key && Date.now() - account.at < ACCOUNT_CACHE_MS)
        return account.value;
      const value = await this.client(key).account();
      account = { at: Date.now(), key, value };
      return value;
    },

    forgetAccount(): void {
      account = null;
    },

    async pause(): Promise<Pause | null> {
      const pause = (await store.get({ key: 'pause' })) as Pause | null;
      if (!pause || typeof pause.until !== 'string') return null;
      if (Date.parse(pause.until) <= Date.now()) return null;
      return pause;
    },

    async setPause(pause: Pause | null): Promise<void> {
      if (pause) await store.set({ key: 'pause', value: pause });
      else await store.delete({ key: 'pause' });
    },

    /** The id of the folder that keeps originals, as last seen. */
    async originalsFolderId(): Promise<number | null> {
      const id: unknown = await store.get({ key: 'originalsFolder' });
      return typeof id === 'number' ? id : null;
    },

    async setOriginalsFolderId(id: number): Promise<void> {
      await store.set({ key: 'originalsFolder', value: id });
    },
  };
};

export type SettingsService = ReturnType<typeof settingsService>;
export default settingsService;
