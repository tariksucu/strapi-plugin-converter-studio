import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * The API key typed on the settings page is kept in Strapi's database encrypted (AES-256-GCM),
 * with a key derived from one of the app's own secrets: `admin.secrets.encryptionKey`
 * (ENCRYPTION_KEY, what Strapi encrypts its API tokens with) or, when the app has none, the
 * first of `server.app.keys` (APP_KEYS). The database alone does not reveal it.
 */

export type SecretSource = 'encryptionKey' | 'appKeys';

export interface SecretMaterial {
  source: SecretSource;
  secret: string;
}

const PREFIX = 'cvs1';
const SOURCE_TAG: Record<SecretSource, string> = { encryptionKey: 'e', appKeys: 'a' };

function deriveKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'strapi-plugin-converter-studio', 'api-key', 32));
}

/** The secret to encrypt with, from the app's configuration; null when it has none. */
export function secretMaterial(get: (path: string) => unknown): SecretMaterial | null {
  const encryptionKey = get('admin.secrets.encryptionKey');
  if (typeof encryptionKey === 'string' && encryptionKey.length >= 8)
    return { source: 'encryptionKey', secret: encryptionKey };
  const appKeys = get('server.app.keys');
  if (Array.isArray(appKeys) && typeof appKeys[0] === 'string' && appKeys[0].length >= 8)
    return { source: 'appKeys', secret: appKeys[0] };
  return null;
}

/** `cvs1.<source>.<iv>.<ciphertext>.<tag>`, all base64url. */
export function encryptSecret(plain: string, material: SecretMaterial): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(material.secret), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    PREFIX,
    SOURCE_TAG[material.source],
    iv.toString('base64url'),
    data.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
  ].join('.');
}

/** The source a stored value was encrypted with, or null when it is not ours. */
export function storedSource(stored: string): SecretSource | null {
  const tag = stored.split('.')[1];
  if (!stored.startsWith(`${PREFIX}.`)) return null;
  if (tag === SOURCE_TAG.encryptionKey) return 'encryptionKey';
  if (tag === SOURCE_TAG.appKeys) return 'appKeys';
  return null;
}

/** The plain value, or null when it cannot be decrypted (another secret, or damaged). */
export function decryptSecret(stored: string, material: SecretMaterial): string | null {
  const parts = stored.split('.');
  if (parts.length !== 5 || parts[0] !== PREFIX || parts[1] !== SOURCE_TAG[material.source])
    return null;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      deriveKey(material.secret),
      Buffer.from(parts[2], 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(parts[4], 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(parts[3], 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

/** What the admin shows of a key: its first 13 characters (`cvs_live_abcd…`). */
export function keyHint(key: string): string {
  return `${key.slice(0, 13)}…`;
}

/** Converter Studio's API keys are `cvs_live_` and 32 letters and digits. */
export function looksLikeApiKey(value: string): boolean {
  return /^cvs_live_[A-Za-z0-9]{32}$/.test(value);
}
