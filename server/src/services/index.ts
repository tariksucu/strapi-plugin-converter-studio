import type { Core } from '@strapi/strapi';
import { PLUGIN_ID } from '../lib/ids';
import engineService, { type EngineService } from './engine';
import jobs from './jobs';
import library from './library';
import settings from './settings';
import uploads from './uploads';

export default {
  settings,
  jobs,
  library,
  engine: engineService,
  uploads,
};

export const engine = (strapi: Core.Strapi): EngineService =>
  strapi.plugin(PLUGIN_ID).service<EngineService>('engine');
