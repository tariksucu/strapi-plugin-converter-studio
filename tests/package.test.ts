import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLUGIN_VERSION } from '../server/src/lib/client';
import { CONVERSION_UID, PLUGIN_ID } from '../server/src/lib/ids';
import routes from '../server/src/routes';

const root = join(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  version: string;
  strapi: { name: string };
  peerDependencies: Record<string, string>;
  dependencies?: Record<string, string>;
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('the package', () => {
  it('has one version and one plugin id everywhere', () => {
    expect(PLUGIN_VERSION).toBe(pkg.version);
    expect(pkg.strapi.name).toBe(PLUGIN_ID);
    expect(CONVERSION_UID).toBe(`plugin::${PLUGIN_ID}.conversion`);
    const adminId = readFileSync(join(root, 'admin/src/pluginId.ts'), 'utf8');
    expect(adminId).toContain(`export const PLUGIN_ID = '${PLUGIN_ID}';`);
  });

  it('needs Strapi 5 and has no runtime dependencies', () => {
    expect(pkg.peerDependencies['@strapi/strapi']).toMatch(/^\^5\./);
    expect(pkg.dependencies ?? {}).toEqual({});
  });

  it('has admin routes only, each behind a permission', () => {
    expect(Object.keys(routes)).toEqual(['admin']);
    for (const route of routes.admin.routes) {
      const [policy] = route.config.policies;
      expect(policy.name).toBe('admin::hasPermissions');
      expect(policy.config.actions[0]).toMatch(new RegExp(`^plugin::${PLUGIN_ID}\\.`));
    }
    // "Check again" only asks the account again (a pause ends by itself once there are credits).
    const writes = routes.admin.routes.filter(
      (route) => route.method !== 'GET' && route.path !== '/status/refresh',
    );
    for (const route of writes)
      expect(route.config.policies[0].config.actions[0]).not.toMatch(/\.read$/);
  });

  it('has an English text for every string of the admin panel, and no unused ones', () => {
    const english = JSON.parse(
      readFileSync(join(root, 'admin/src/translations/en.json'), 'utf8'),
    ) as Record<string, string>;
    const used = new Map<string, string>();
    const call = /\bt\(\s*'([\w.]+)',\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g;
    for (const file of files(join(root, 'admin/src')).filter((f) => /\.tsx?$/.test(f))) {
      for (const match of readFileSync(file, 'utf8').matchAll(call))
        used.set(match[1], match[2].slice(1, -1).replace(/\\(['"])/g, '$1'));
    }
    for (const [id, text] of used) expect(english[id], id).toBe(text);
    const extra = Object.keys(english).filter(
      (id) => !used.has(id) && !['plugin.name', 'settings.link'].includes(id),
    );
    expect(extra).toEqual([]);
  });
});
