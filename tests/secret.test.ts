import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  keyHint,
  looksLikeApiKey,
  secretMaterial,
  storedSource,
} from '../server/src/lib/secret';

const KEY = `cvs_live_${'Ab1'.repeat(10)}xy`;
const config = (values: Record<string, unknown>) => (path: string) => values[path];

describe('the saved API key', () => {
  it('is encrypted and decrypted with the same secret', () => {
    const material = { source: 'encryptionKey' as const, secret: 'a-long-encryption-key' };
    const stored = encryptSecret(KEY, material);
    expect(stored).not.toContain(KEY);
    expect(stored.startsWith('cvs1.e.')).toBe(true);
    expect(storedSource(stored)).toBe('encryptionKey');
    expect(decryptSecret(stored, material)).toBe(KEY);
  });

  it('differs every time (random IV)', () => {
    const material = { source: 'appKeys' as const, secret: 'first-app-key' };
    expect(encryptSecret(KEY, material)).not.toBe(encryptSecret(KEY, material));
  });

  it('cannot be read with another secret, another source or when damaged', () => {
    const stored = encryptSecret(KEY, { source: 'encryptionKey', secret: 'secret-one' });
    expect(decryptSecret(stored, { source: 'encryptionKey', secret: 'secret-two' })).toBeNull();
    expect(decryptSecret(stored, { source: 'appKeys', secret: 'secret-one' })).toBeNull();
    const damaged = stored.slice(0, -4) + (stored.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect(decryptSecret(damaged, { source: 'encryptionKey', secret: 'secret-one' })).toBeNull();
    expect(
      decryptSecret('plain text', { source: 'encryptionKey', secret: 'secret-one' }),
    ).toBeNull();
    expect(storedSource('plain text')).toBeNull();
  });

  it("prefers Strapi's ENCRYPTION_KEY, then APP_KEYS", () => {
    expect(
      secretMaterial(
        config({ 'admin.secrets.encryptionKey': 'enc-key-123', 'server.app.keys': ['app-key-1'] }),
      ),
    ).toEqual({ source: 'encryptionKey', secret: 'enc-key-123' });
    expect(secretMaterial(config({ 'server.app.keys': ['app-key-1', 'app-key-2'] }))).toEqual({
      source: 'appKeys',
      secret: 'app-key-1',
    });
    expect(secretMaterial(config({ 'admin.secrets.encryptionKey': 'short' }))).toBeNull();
    expect(secretMaterial(config({}))).toBeNull();
  });

  it('is shown only by its first characters', () => {
    expect(keyHint(KEY)).toBe('cvs_live_Ab1A…');
  });

  it('must look like a Converter Studio key', () => {
    expect(looksLikeApiKey(KEY)).toBe(true);
    expect(looksLikeApiKey(`${KEY}x`)).toBe(false);
    expect(looksLikeApiKey('cvs_live_short')).toBe(false);
    expect(looksLikeApiKey(`sk_live_${'a'.repeat(32)}`)).toBe(false);
  });
});
