import './node-workspaces';

const { runServiceProcess } = await import('@kite-ai/service/main');
await runServiceProcess();
