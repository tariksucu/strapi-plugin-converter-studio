import type { Core } from '@strapi/strapi';
import { installUploadHook } from './services/uploads';

const register = ({ strapi }: { strapi: Core.Strapi }) => {
  installUploadHook(strapi);
};

export default register;
