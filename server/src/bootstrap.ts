import type { Core } from '@strapi/strapi';
import { PLUGIN_ID } from './lib/ids';
import { engine } from './services';

interface PermissionService {
  actionProvider: { registerMany(actions: Record<string, string>[]): Promise<void> };
}

const bootstrap = async ({ strapi }: { strapi: Core.Strapi }) => {
  const permissions = strapi.service('admin::permission') as PermissionService;
  await permissions.actionProvider.registerMany([
    {
      section: 'plugins',
      displayName: 'See conversions and the files to convert',
      uid: 'read',
      pluginName: PLUGIN_ID,
    },
    {
      section: 'plugins',
      displayName: 'Convert files, approve and retry conversions',
      uid: 'convert',
      pluginName: PLUGIN_ID,
    },
    {
      section: 'plugins',
      displayName: 'Read the settings',
      uid: 'settings.read',
      subCategory: 'settings',
      pluginName: PLUGIN_ID,
    },
    {
      section: 'plugins',
      displayName: 'Change the settings and the API key',
      uid: 'settings.update',
      subCategory: 'settings',
      pluginName: PLUGIN_ID,
    },
  ]);

  // Only a server that listens converts in the background: `strapi export`, `configuration:dump`
  // and the other CLI commands run bootstrap too, but never listen.
  strapi.server.httpServer.once('listening', () => engine(strapi).start());
};

export default bootstrap;
