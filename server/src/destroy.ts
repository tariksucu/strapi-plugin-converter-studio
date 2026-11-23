import type { Core } from '@strapi/strapi';
import { engine } from './services';

const destroy = ({ strapi }: { strapi: Core.Strapi }) => {
  engine(strapi).stop();
};

export default destroy;
