/** The plugin's id in Strapi (`strapi.name` in package.json). */
export const PLUGIN_ID = 'converter-studio';
export const CONVERSION_UID = 'plugin::converter-studio.conversion';
export const FILE_UID = 'plugin::upload.file';
export const FOLDER_UID = 'plugin::upload.folder';
/** The folder that keeps the originals of converted files. */
export const ORIGINALS_FOLDER_NAME = 'Converter Studio originals';

export const ACTIONS = {
  read: `plugin::${PLUGIN_ID}.read`,
  convert: `plugin::${PLUGIN_ID}.convert`,
  settingsRead: `plugin::${PLUGIN_ID}.settings.read`,
  settingsUpdate: `plugin::${PLUGIN_ID}.settings.update`,
} as const;
