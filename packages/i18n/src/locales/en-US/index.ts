import activity from './activity';
import approvals from './approvals';
import browser from './browser';
import common from './common';
import conversation from './conversation';
import counts from './counts';
import design from './design';
import extensions from './extensions';
import files from './files';
import interaction from './interaction';
import language from './language';
import mcp from './mcp';
import modelInput from './model-input';
import models from './models';
import native from './native';
import permissions from './permissions';
import plugins from './plugins';
import projects from './projects';
import providerHelp from './provider-help';
import providerNames from './provider-names';
import publicViews from './public-views';
import recovery from './recovery';
import schedule from './schedule';
import settings from './settings';
import tools from './tools';
import trace from './trace';
export default {
  activity: {
    ...counts.activity,
    ...tools,
    ...approvals,
    ...conversation,
    ...projects,
    ...browser,
    ...activity,
  },
  content: { ...counts.content, ...files, ...trace, ...schedule, ...design },
  interaction,
  settings: { ...counts.settings, ...extensions, ...mcp, ...settings, ...models },
  common,
  language,
  publicViews,
  recovery,
  modelInput,
  providerNames,
  providerHelp,
  plugins,
  permissions,
  native,
};
