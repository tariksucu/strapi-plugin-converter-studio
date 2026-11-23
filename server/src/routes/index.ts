import { ACTIONS } from '../lib/ids';

/** Admin routes only (`/converter-studio/...`, admin login required); nothing on the Content API. */
const can = (action: string) => ({
  policies: [{ name: 'admin::hasPermissions', config: { actions: [action] } }],
});

export default {
  admin: {
    type: 'admin',
    routes: [
      {
        method: 'GET',
        path: '/settings',
        handler: 'settings.get',
        config: can(ACTIONS.settingsRead),
      },
      {
        method: 'PUT',
        path: '/settings',
        handler: 'settings.update',
        config: can(ACTIONS.settingsUpdate),
      },
      { method: 'GET', path: '/status', handler: 'status.get', config: can(ACTIONS.read) },
      {
        method: 'POST',
        path: '/status/refresh',
        handler: 'status.refresh',
        config: can(ACTIONS.read),
      },
      { method: 'GET', path: '/files', handler: 'files.find', config: can(ACTIONS.read) },
      {
        method: 'POST',
        path: '/files/convert',
        handler: 'files.convert',
        config: can(ACTIONS.convert),
      },
      {
        method: 'GET',
        path: '/conversions',
        handler: 'conversions.find',
        config: can(ACTIONS.read),
      },
      {
        method: 'POST',
        path: '/conversions/:id/approve',
        handler: 'conversions.approve',
        config: can(ACTIONS.convert),
      },
      {
        method: 'POST',
        path: '/conversions/:id/retry',
        handler: 'conversions.retry',
        config: can(ACTIONS.convert),
      },
      {
        method: 'POST',
        path: '/conversions/:id/cancel',
        handler: 'conversions.cancel',
        config: can(ACTIONS.convert),
      },
    ],
  },
};
