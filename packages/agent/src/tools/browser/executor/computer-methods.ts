// The guest only exposes these names. Host adapters independently validate
// the action, target, observation and permission before every native dispatch.
const common = [
  'batch',
  'status',
  'permissions',
  'version',
  'traceShow',
  'traceExport',
  'launch',
  'listApps',
  'listWindows',
  'listDisplays',
  'listSurfaces',
  'moveWindow',
  'resizeWindow',
  'snapshot',
  'find',
  'get',
  'is',
  'wait',
  'waitFor',
  'click',
  'setValue',
  'select',
  'toggle',
  'check',
  'uncheck',
  'expand',
  'collapse',
  'scrollTo',
  'drag',
  'doubleClick',
  'rightClick',
  'scroll',
  'press',
] as const;

export const computerScriptMethods = Object.freeze([
  ...common,
  'type',
  'restore',
  'maximize',
  'minimize',
]);
export const macComputerScriptMethods = Object.freeze([
  ...common,
  'minimize',
  'tripleClick',
  'type',
  'focus',
  'open',
  'save',
]);

// Also serialized into the Windows guest. Do not capture host state.
export function computerBatchApi(request: (method: string, args: unknown) => Promise<unknown>) {
  const send = (action: string, name?: string, items?: unknown[], options?: unknown) =>
    request('batch', { action, name, items, options });
  return {
    batch: Object.freeze({
      status: (name: string) => send('status', name),
      read: (name: string, items: unknown[], options: unknown) =>
        send('read', name, items, options),
      run: (name: string, items: unknown[], options: unknown) => send('run', name, items, options),
      resume: (name: string, items: unknown[], options: unknown) =>
        send('resume', name, items, options),
      review: (name: string, items: unknown[], options: unknown) =>
        send('review', name, items, options),
      windows: (ids?: string[]) => send('windows', undefined, ids),
    }),
    flows: Object.freeze({
      save: (name: string, steps: unknown[]) => send('saveFlow', name, steps),
      list: () => send('listFlows'),
      steps: (name: string) => send('flowSteps', name),
      run: (name: string, items: unknown[], options: unknown) =>
        send('runFlow', name, items, options),
    }),
  };
}
