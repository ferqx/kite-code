import { listenFetch } from './fetch-listener';
import { createServer } from './http/server/create-server';
import { registerLifecycle } from './http/server/register-lifecycle';
import { registerResources } from './http/server/register-resources';
import { registerSessions } from './http/server/register-sessions';

/** Thin HTTP projection of the public Agent API. No execution loop lives here. */
export async function startService(...args: Parameters<typeof createServer>) {
  const serviceHost = createServer(...args);
  const resources = registerResources(serviceHost);
  const controlRoutes = registerLifecycle(serviceHost, resources, () => server.stop(true));
  registerSessions(serviceHost);
  const { app, eventFeed, serverInfo, token, lifecycle } = serviceHost;
  const { beginShutdown } = controlRoutes;
  app.get('/v1/events', (context) =>
    eventFeed.response(context.req.raw, () => server.noIdleTimeout(context.req.raw)),
  );
  const server = await listenFetch({ fetch: (request) => app.fetch(request) });
  serviceHost.endpoint = `http://127.0.0.1:${server.port}`;
  const info = await serverInfo().catch(async (error) => {
    await server.stop(true);
    throw error;
  });
  const bootstrap = { endpoint: serviceHost.endpoint, token, ...info };
  return {
    endpoint: serviceHost.endpoint,
    bootstrap,
    closedPromise: lifecycle.closedPromise,
    close({ desktopParentLost = false }: { desktopParentLost?: boolean } = {}) {
      const result = beginShutdown('cancel', desktopParentLost);
      if (!result.accepted) throw Error('lifecycle_busy');
      return result.completion;
    },
  };
}
export type { ServiceOptions } from './http/server/shared';
