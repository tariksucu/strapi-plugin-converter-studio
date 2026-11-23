import type { StrapiApp } from '@strapi/strapi/admin';
import { PluginIcon } from './components/PluginIcon';
import { PERMISSIONS, PLUGIN_ID } from './pluginId';

const plugin: StrapiApp['appPlugins'][string] = {
  register(app) {
    app.addMenuLink({
      to: `plugins/${PLUGIN_ID}`,
      icon: PluginIcon,
      intlLabel: { id: `${PLUGIN_ID}.plugin.name`, defaultMessage: 'Converter Studio' },
      Component: () => import('./pages/HomePage'),
      permissions: PERMISSIONS.read,
    });

    // A section of its own in Settings (a section object works since Strapi 5.0).
    app.addSettingsLink(
      {
        id: PLUGIN_ID,
        intlLabel: { id: `${PLUGIN_ID}.plugin.name`, defaultMessage: 'Converter Studio' },
      },
      {
        id: 'settings',
        to: PLUGIN_ID,
        intlLabel: { id: `${PLUGIN_ID}.settings.link`, defaultMessage: 'Configuration' },
        Component: () => import('./pages/SettingsPage'),
        permissions: PERMISSIONS.settingsRead,
      },
    );

    app.registerPlugin({ id: PLUGIN_ID, name: 'Converter Studio' });
  },

  async registerTrads({ locales }: { locales: string[] }) {
    return Promise.all(
      locales.map(async (locale) => {
        try {
          const { default: data } = (await import(`./translations/${locale}.json`)) as {
            default: Record<string, string>;
          };
          return {
            data: Object.fromEntries(
              Object.entries(data).map(([key, value]) => [`${PLUGIN_ID}.${key}`, value]),
            ),
            locale,
          };
        } catch {
          return { data: {}, locale };
        }
      }),
    );
  },
};

export default plugin;
