/**
 * The plugin's configuration (`config/plugins.ts` of the app):
 *
 *   'converter-studio': {
 *     config: { apiKey: env('CONVERTER_STUDIO_API_KEY') },
 *   },
 *
 * `apiKey` set here wins over a key saved on the settings page. `apiUrl` is only for testing
 * against another Converter Studio server.
 */
export interface PluginConfig {
  apiKey?: string | null;
  apiUrl?: string;
}

export default {
  default: {
    apiKey: null,
    apiUrl: 'https://converter.studio/api',
  } satisfies PluginConfig,
  validator(config: PluginConfig) {
    if (config.apiKey !== undefined && config.apiKey !== null && typeof config.apiKey !== 'string')
      throw new Error('converter-studio: apiKey must be a string.');
    if (config.apiUrl !== undefined) {
      let url: URL;
      try {
        url = new URL(config.apiUrl);
      } catch {
        throw new Error('converter-studio: apiUrl must be a URL.');
      }
      if (!/^https?:$/.test(url.protocol))
        throw new Error('converter-studio: apiUrl must start with https:// or http://.');
    }
  },
};
