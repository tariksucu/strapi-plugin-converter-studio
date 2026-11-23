export const PLUGIN_ID = 'converter-studio';

export const PERMISSIONS = {
  read: [{ action: `plugin::${PLUGIN_ID}.read`, subject: null }],
  convert: [{ action: `plugin::${PLUGIN_ID}.convert`, subject: null }],
  settingsRead: [{ action: `plugin::${PLUGIN_ID}.settings.read`, subject: null }],
  settingsUpdate: [{ action: `plugin::${PLUGIN_ID}.settings.update`, subject: null }],
};
