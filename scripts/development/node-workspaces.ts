import { resolve } from 'node:path';
import { registerDevelopmentWorkspaces } from './node-workspace-resolution';

registerDevelopmentWorkspaces(resolve(import.meta.dirname, '../..'));
