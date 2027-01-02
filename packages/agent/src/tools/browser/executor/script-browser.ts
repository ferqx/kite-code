import type { parse as parseJavaScript } from '@babel/parser';
import { roleText } from '../snapshot-text';

// The REPL returns the final expression. A local async wrapper normally
// discards it. Use syntax positions instead of splitting on semicolons in
// strings, comments or nested functions. Never run a script twice.
export function localCell(code: string, parse: typeof parseJavaScript) {
  let body = code;
  try {
    const last = parse(code, {
      sourceType: 'module',
      allowReturnOutsideFunction: true,
      createParenthesizedExpressions: true,
    }).program.body.at(-1);
    if (last?.type === 'ExpressionStatement') {
      const { start, end } = last.expression;
      if (start != null && end != null)
        body = `${code.slice(0, start)}return (${code.slice(start, end)})${code.slice(end)}`;
    }
  } catch (error) {
    // The interpreter owns the diagnostic for invalid code.
    if (!(error instanceof SyntaxError)) throw error;
  }
  return `await (async () => {\n${body}\n})()`;
}

// Parse inside the OS sandbox before any API request. Shared lexical
// declarations persist until the environment is released.
export function scriptCells(parse: typeof parseJavaScript) {
  let declarations = '';
  return (code: string) => {
    const declares = /\b(?:var|const|let|function|class)\b/u.test(code);
    if (!declares && !code.includes('return')) return code;
    const combined = `${declarations}\n;\n${code}`;
    if (combined.length > 65536) return localCell(code, parse);
    try {
      parse(combined, { sourceType: 'module' });
      if (declares) declarations = combined;
      return code;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return localCell(code, parse);
    }
  };
}

// Derive plain text solely from the already checked observation. A second
// page read would invalidate this observation's button and field references.
// Keep the derived copy local unless the script explicitly returns it.
async function withSnapshotText(request: Promise<unknown>): Promise<unknown> {
  const view = await request;
  if (
    !view ||
    typeof view !== 'object' ||
    !('snapshot' in view) ||
    typeof view.snapshot !== 'string'
  )
    throw Error('browser_executor_invalid_snapshot');
  return Object.defineProperty({ ...view }, 'text', {
    value: roleText(view.snapshot, 'statictext').join('\n'),
  });
}

/** Interpreter facade. The host checks aliases, arguments and page ownership
 * on every request, even if code running in this process bypasses this facade. */
export function scriptBrowser(call: (method: string, args: unknown) => Promise<unknown>) {
  return browserFacade(call, withSnapshotText);
}

// Keep the factory self-contained. Its compiled source also executes inside
// Windows QuickJS with a guest-only request and snapshot decoder.
export function browserFacade(
  call: (method: string, args: unknown) => Promise<unknown>,
  withSnapshotText: (request: Promise<unknown>) => Promise<unknown>,
) {
  function changedLines(old: string[], after: string[]) {
    let start = 0,
      end = 0;
    while (start < old.length && start < after.length && old[start] === after[start]) start++;
    while (
      start + end < old.length &&
      start + end < after.length &&
      old[old.length - 1 - end] === after[after.length - 1 - end]
    )
      end++;
    return {
      start,
      removed: old.slice(start, old.length - end),
      added: after.slice(start, after.length - end),
    };
  }
  function checkOptions(value: unknown, keys: string[]) {
    if (
      value !== undefined &&
      (!value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).some((key) => !keys.includes(key)))
    )
      throw Error('browser_api_arguments');
  }
  type LoadOptions = {
    waitUntil?: 'load' | 'domcontentloaded' | 'networkidle';
    timeoutMs?: number;
  };
  type NewOptions = LoadOptions & { label?: string; webMCP?: boolean };
  function loadOptions(options?: LoadOptions, additional: string[] = []) {
    checkOptions(options, ['waitUntil', 'timeoutMs', ...additional]);
    return {
      ...(options?.waitUntil === undefined ? {} : { waitUntil: options.waitUntil }),
      ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    };
  }
  function tab(id: unknown) {
    if (typeof id !== 'string') throw Error('browser_executor_invalid_page');
    const run = (method: string, args: Record<string, unknown> = {}) =>
      call(method, { id, ...args });
    // Locator objects stay in the guest. Only their bounded data crosses the
    // wire, so drag source and destination can be resolved in one observation.
    const locators = new WeakMap<object, unknown>();
    type ClickOptions = {
      button?: 'left' | 'right' | 'middle';
      modifiers?: ('Alt' | 'Control' | 'Meta' | 'Shift')[];
    };
    type TypeOptions = { clear?: boolean; delayMs?: number };
    type DragOptions = { steps?: number; durationMs?: number };
    function locator(target: unknown) {
      const selectOption = (
        value: string | string[] | { label: string } | { value: string },
        options?: { by?: 'label' | 'value' },
      ) => {
        checkOptions(options, ['by']);
        if (typeof value === 'object' && value && !Array.isArray(value)) {
          if (
            Object.keys(value).length !== 1 ||
            options !== undefined ||
            (!Object.hasOwn(value, 'label') && !Object.hasOwn(value, 'value'))
          )
            throw Error('browser_api_arguments');
          return 'label' in value
            ? run('selectOption', { target, value: value.label, by: 'label' })
            : run('selectOption', { target, value: value.value, by: 'value' });
        }
        return run('selectOption', { target, value, by: options?.by });
      };
      function indexed(index: number): ReturnType<typeof locator> {
        if (typeof target !== 'object' || !target) throw Error('browser_api_arguments');
        return locator({ ...target, index });
      }
      const api = Object.freeze({
        count: () => run('count', { target }),
        first: () => indexed(0),
        last: () => indexed(-1),
        nth: (index: number) => indexed(index),
        getText: () => run('getText', { target }),
        getHTML: () => run('getHTML', { target }),
        screenshot: (...args: unknown[]) => {
          if (args.length) throw Error('browser_api_arguments');
          return run('elementScreenshot', { target });
        },
        upload: (...args: unknown[]) => {
          if (args.length) throw Error('browser_api_arguments');
          return run('upload', { target });
        },
        download: (options?: { timeoutMs?: number }, ...args: unknown[]) => {
          checkOptions(options, ['timeoutMs']);
          if (args.length) throw Error('browser_api_arguments');
          return run('download', { target, timeoutMs: options?.timeoutMs });
        },
        getValue: () => run('getValue', { target }),
        inputValue: () => run('getValue', { target }),
        getAttribute: (attribute: string) => run('getAttribute', { target, attribute }),
        isVisible: () => run('isVisible', { target }),
        isEnabled: () => run('isEnabled', { target }),
        isChecked: () => run('isChecked', { target }),
        getBox: () => run('getBox', { target }),
        getStyles: () => run('getStyles', { target }),
        waitFor: (options?: { state?: string; timeoutMs?: number }) => {
          checkOptions(options, ['state', 'timeoutMs']);
          return run('waitFor', { target, state: options?.state, timeoutMs: options?.timeoutMs });
        },
        type: (value: string, options?: TypeOptions) => {
          checkOptions(options, ['clear', 'delayMs']);
          return run('type', { target, value, clear: options?.clear, delayMs: options?.delayMs });
        },
        highlight: (durationMs?: number) => run('highlight', { target, durationMs }),
        scroll: (direction: string, amount?: number) =>
          run('scroll', { target, direction, amount }),
        doubleClick: (options?: ClickOptions) => {
          checkOptions(options, ['button', 'modifiers']);
          return run('dblclick', {
            target,
            button: options?.button,
            modifiers: options?.modifiers,
          });
        },
        focus: () => run('focus', { target }),
        scrollIntoView: () => run('scrollintoview', { target }),
        tap: () => run('tap', { target }),
        dragTo: (destination: object | string, options?: DragOptions) => {
          checkOptions(options, ['steps', 'durationMs']);
          return run('drag', {
            target,
            destination: typeof destination === 'string' ? destination : locators.get(destination),
            steps: options?.steps,
            durationMs: options?.durationMs,
          });
        },
        allTextContents: () => run('texts', { target }),
        innerText: () => run('text', { target }),
        click: (options?: ClickOptions & { newTab?: boolean }) => {
          checkOptions(options, ['button', 'modifiers', 'newTab']);
          return run('click', {
            target,
            button: options?.button,
            modifiers: options?.modifiers,
            newTab: options?.newTab,
          });
        },
        fill: (value: string) => run('fill', { target, value }),
        hover: () => run('hover', { target }),
        check: () => run('check', { target }),
        uncheck: () => run('uncheck', { target }),
        selectOption,
      });
      locators.set(api, target);
      return api;
    }
    const snapshot = (options?: {
      expectUrl?: string;
      interactive?: boolean;
      compact?: boolean;
      depth?: number;
      scope?: { role: string; name?: string };
      includeUrls?: boolean;
      maxLinks?: number;
      delta?: boolean;
    }) => {
      checkOptions(options, [
        'expectUrl',
        'interactive',
        'compact',
        'depth',
        'scope',
        'includeUrls',
        'maxLinks',
        'delta',
      ]);
      checkOptions(options?.scope, ['role', 'name']);
      return withSnapshotText(
        run('snapshot', {
          expectUrl: options?.expectUrl,
          interactive: options?.interactive,
          compact: options?.compact,
          depth: options?.depth,
          scope: options?.scope,
          includeUrls: options?.includeUrls,
          maxLinks: options?.maxLinks,
          delta: options?.delta,
        }),
      );
    };
    const plain = async (options?: {
      outline?: boolean;
      filter?: string;
      scope?: { role: string; name?: string };
    }) => {
      checkOptions(options, ['filter', 'outline', 'scope']);
      const filter = options?.filter;
      if (
        (options?.outline !== undefined && typeof options.outline !== 'boolean') ||
        (filter !== undefined &&
          (typeof filter !== 'string' || !filter.length || filter.length > 1000))
      )
        throw Error('browser_api_arguments');
      const view = (await snapshot({ scope: options?.scope })) as {
        snapshot: string;
        url: string;
        title: string;
        text: string;
        truncated: boolean;
        userAction?: string;
      };
      const selected = (line: string) => !filter || line.includes(filter);
      const headings = options?.outline
        ? view.snapshot
            .split('\n')
            .flatMap((line) => {
              const name = /^\s*- heading ("(?:[^"\\]|\\.)*")/.exec(line)?.[1];
              return name ? [String(JSON.parse(name))] : [];
            })
            .filter(selected)
        : undefined;
      return {
        url: view.url,
        title: view.title,
        text: filter ? view.text.split('\n').filter(selected).join('\n') : view.text,
        ...(headings ? { outline: headings } : {}),
        truncated: view.truncated,
        ...(view.userAction ? { userAction: view.userAction } : {}),
      };
    };
    type FrameTarget = { name: string } | { url: string } | { ref: string };
    type AuditOptions = {
      scope?: { role: string; name?: string };
      rules?: string[];
      tags?: string[];
    };
    const audit = (options?: AuditOptions, frameToken?: string) => {
      checkOptions(options, ['scope', 'rules', 'tags']);
      checkOptions(options?.scope, ['role', 'name']);
      if (options?.tags !== undefined && options?.rules !== undefined)
        throw Error('browser_api_arguments');
      return run('a11y', { options: frameToken ? { ...options, frameToken } : options });
    };
    function frame(target: FrameTarget, parentToken?: string) {
      const pending = bindFrame(target, parentToken);
      // A chained read uses the same verified binding as the awaited handle.
      return Object.defineProperty(pending, 'snapshot', {
        value: async () => (await pending).snapshot(),
      });
    }
    async function bindFrame(target: FrameTarget, parentToken?: string) {
      checkOptions(target, ['name', 'url', 'ref']);
      if (target && 'ref' in target) {
        if (
          Object.keys(target).length !== 1 ||
          typeof target.ref !== 'string' ||
          !/^frame-[a-f0-9-]{36}$/.test(target.ref)
        )
          throw Error('browser_api_arguments');
      }
      const initial = (await withSnapshotText(
        run('frame', {
          target:
            target && 'ref' in target
              ? { token: target.ref, ...(parentToken ? { parentToken } : {}) }
              : parentToken
                ? { ...target, parentToken }
                : target,
        }),
      )) as {
        token: string;
        depth?: number;
        url: string;
        title: string;
        userAction?: string;
      };
      let priorText = (initial as { text?: string }).text;
      let afterClick = false;
      const readFrame = async () => {
        const result = (await withSnapshotText(
          run('frame', { target: { token: initial.token } }),
        )) as Record<string, unknown>;
        const { token: _token, ...view } = result;
        return Object.defineProperty(view, 'text', { value: result.text });
      };
      const frameSnapshot = async () => {
        const settle = afterClick;
        afterClick = false;
        let view = await readFrame();
        // Only settle a requested read, never repeat the input or switch documents.
        if (settle)
          for (const ms of [250, 500, 1000]) {
            if (view.userAction || view.truncated || view.text !== priorText) break;
            await run('waitForTimeout', { ms });
            view = await readFrame();
          }
        priorText = typeof view.text === 'string' ? view.text : undefined;
        return view;
      };
      const findInFrame = (locator: object) => {
        const request = (action: string, args: Record<string, unknown> = {}) =>
          run('frameAction', { token: initial.token, locator, command: { action, ...args } });
        return Object.freeze({
          count: () => request('count'),
          getText: () => request('getText'),
          getValue: () => request('getValue'),
          inputValue: () => request('getValue'),
          getStyles: () => request('getStyles'),
          getBox: () => request('getBox'),
          getAttribute: (attribute: string) => request('getAttribute', { attribute }),
          isEnabled: () => request('isEnabled'),
          isVisible: () => request('isVisible'),
          isChecked: () => request('isChecked'),
          fill: (value: string) => request('fill', { value }),
          type: (value: string) => request('type', { value }),
          check: () => request('check'),
          uncheck: () => request('uncheck'),
          click: async () => {
            const result = await request('click');
            afterClick = result === null;
            return result;
          },
          selectOption: (
            value: string | string[] | { label: string } | { value: string },
            options?: { by?: 'label' | 'value' },
          ) => {
            checkOptions(options, ['by']);
            if (value && typeof value === 'object' && !Array.isArray(value)) {
              if (
                options !== undefined ||
                Object.keys(value).length !== 1 ||
                (!Object.hasOwn(value, 'label') && !Object.hasOwn(value, 'value'))
              )
                throw Error('browser_api_arguments');
              return 'label' in value
                ? request('select', { values: [value.label], by: 'label' })
                : request('select', { values: [value.value], by: 'value' });
            }
            return request('select', {
              values: Array.isArray(value) ? value : [value],
              by: options?.by,
            });
          },
        });
      };
      return Object.freeze({
        getByLabel: (value: string, options?: { exact?: boolean }) => {
          checkOptions(options, ['exact']);
          if (options?.exact !== undefined && options.exact !== true)
            throw Error('browser_api_arguments');
          return findInFrame({ kind: 'label', value });
        },
        getByRole: (role: string, options?: { name?: string; exact?: boolean }) => {
          checkOptions(options, ['name', 'exact']);
          if (options?.exact !== undefined && options.exact !== true)
            throw Error('browser_api_arguments');
          return findInFrame({ role, name: options?.name });
        },
        url: initial.url,
        title: initial.title,
        depth: initial.depth ?? 1,
        frame: (child: FrameTarget): ReturnType<typeof frame> => frame(child, initial.token),
        frames: async () =>
          ((await frameSnapshot()) as { frames?: { ref: string }[] }).frames ?? [],
        a11y: (options?: AuditOptions) => audit(options, initial.token),
        ...(initial.userAction ? { userAction: initial.userAction } : {}),
        snapshot: frameSnapshot,
        waitForText: (text: string, timeoutMs?: number) =>
          run('frameWaitForText', { token: initial.token, text, timeoutMs }),
        main: (): ReturnType<typeof tab> => tab(id),
      });
    }
    return Object.freeze({
      id,
      snapshot,
      read: plain,
      upload: (ref: string, ...args: unknown[]) => locator(ref).upload(...args),
      download: (ref: string, options?: { timeoutMs?: number }) => locator(ref).download(options),
      waitForDownload: (downloadId: string, timeoutMs?: number) =>
        run('waitForDownload', { downloadId, timeoutMs }),
      frame: (target: FrameTarget) => frame(target),
      batch: Object.freeze({
        frames: (frames: unknown[]) => run('batchFrames', { frames }),
        status: (name: string) => call('batchStatus', { name }),
        read: (name: string, items: unknown[], options?: { limit?: number }) =>
          run('batchRead', { name, items, options }),
        review: (name: string, items: unknown[]) => run('batchReview', { name, items }),
        run: (name: string, items: unknown[], options: { allowWrite: true; limit?: number }) =>
          run('batchRun', { name, items, options }),
      }),
      frames: async () => ((await snapshot()) as { frames?: { ref: string }[] }).frames ?? [],
      a11y: (options?: AuditOptions) => audit(options),
      flows: Object.freeze({
        list: () => run('flowList'),
        save: (name: string, steps: unknown[]) => run('flowSave', { name, steps }),
        steps: (name: string) => run('flowSteps', { name }),
        run: (
          name: string,
          options?: { fields?: Record<string, string>; allowWrite?: boolean },
        ) => {
          checkOptions(options, ['fields', 'allowWrite']);
          return run('flowRun', { name, fields: options?.fields, allowWrite: options?.allowWrite });
        },
      }),
      keep: (mode: 'live' | 'throttled' | 'frozen', options?: { timeoutMs?: number }) => {
        checkOptions(options, ['timeoutMs']);
        return run('tabKeep', { mode, timeoutMs: options?.timeoutMs });
      },
      webMCP: Object.freeze({
        list: (options?: { tool?: string }) => {
          checkOptions(options, ['tool']);
          return run('webMcpList', options?.tool === undefined ? {} : { tool: options.tool });
        },
        async invoke(
          name: string,
          input: Record<string, string> = {},
          options?: { detach?: boolean; waitTimeoutMs?: number },
        ) {
          checkOptions(options, ['detach', 'waitTimeoutMs']);
          const pending = (await run('webMcpInvoke', {
            name,
            input,
            detach: options?.detach,
            timeoutMs: options?.waitTimeoutMs,
          })) as { status: string; handle: string };
          if (options?.detach || pending.status !== 'pending') return pending;
          return run('webMcpResult', { handle: pending.handle, timeoutMs: options?.waitTimeoutMs });
        },
        result: (handle: string, timeoutMs?: number) => run('webMcpResult', { handle, timeoutMs }),
        cancel: (handle: string, timeoutMs?: number) => run('webMcpCancel', { handle, timeoutMs }),
      }),
      close: (...args: unknown[]) => {
        if (args.length) throw Error('browser_api_arguments');
        return run('closeTab');
      },
      pdf: () => run('pdf'),
      url: () => run('url'),
      title: () => run('title'),
      async diffSnapshot(
        baseline: string | { snapshot: string },
        options?: Parameters<typeof snapshot>[0],
      ) {
        const normalize = (
          view:
            | string
            | { snapshot: string; urls?: { ref: string; url: string }[]; urlsIncomplete?: boolean },
        ) => {
          if (
            options?.includeUrls &&
            (typeof view === 'string' || view.urlsIncomplete !== false || !Array.isArray(view.urls))
          )
            throw Error('browser_locator_incomplete');
          const links = new Map<string, string>();
          if (options?.includeUrls && typeof view !== 'string')
            for (const { ref, url } of view.urls!) links.set(ref, url);
          return (typeof view === 'string' ? view : view.snapshot)
            .split('\n')
            .map((line) =>
              line.replace(/ \[ref=([a-zA-Z0-9_-]+)\]$/, (_, ref: string) =>
                links.has(ref) ? ' ' + JSON.stringify(links.get(ref)) : '',
              ),
            );
        };
        const old = normalize(baseline);
        const current = (await snapshot(options)) as {
          snapshot: string;
          truncated: boolean;
          userAction?: string;
        };
        const after = normalize(current);
        return {
          ...changedLines(old, after),
          truncated:
            current.truncated ||
            (typeof baseline !== 'string' && 'truncated' in baseline && !!baseline.truncated),
          ...(current.userAction ? { userAction: current.userAction } : {}),
        };
      },
      screenshot: (options?: {
        clip?: { x: number; y: number; width: number; height: number };
        fullPage?: boolean;
        annotate?: boolean;
        format?: 'png' | 'jpeg';
        quality?: number;
        ifChanged?: string;
        threshold?: number;
      }) => {
        checkOptions(options, [
          'clip',
          'fullPage',
          'annotate',
          'format',
          'quality',
          'ifChanged',
          'threshold',
        ]);
        return run('screenshot', {
          clip: options?.clip,
          fullPage: options?.fullPage,
          annotate: options?.annotate,
          format: options?.format,
          quality: options?.quality,
          ifChanged: options?.ifChanged,
          threshold: options?.threshold,
        });
      },
      diffScreenshot: (
        before: string,
        after: string,
        threshold = 0,
        options?: { image?: boolean },
      ) => {
        checkOptions(options, ['image']);
        return run('diffScreenshot', { before, after, threshold, image: options?.image });
      },
      navigate: (url: string, options?: LoadOptions) =>
        withSnapshotText(run('navigate', { url, ...loadOptions(options) })),
      back: (options?: LoadOptions) => withSnapshotText(run('back', loadOptions(options))),
      forward: (options?: LoadOptions) => withSnapshotText(run('forward', loadOptions(options))),
      reload: (options?: LoadOptions) => withSnapshotText(run('reload', loadOptions(options))),
      getByRole: (role: string, options?: { name?: string; exact?: boolean }) => {
        checkOptions(options, ['name', 'exact']);
        return locator({ role, name: options?.name, exact: options?.exact });
      },
      getByLabel: (value: string, options?: { exact?: boolean }) => {
        checkOptions(options, ['exact']);
        return locator({ kind: 'label', value, exact: options?.exact });
      },
      getByText: (value: string, options?: { exact?: boolean }) => {
        checkOptions(options, ['exact']);
        return locator({ kind: 'text', value, exact: options?.exact });
      },
      getByTitle: (value: string) => locator({ kind: 'title', value }),
      getByTestId: (value: string) => locator({ kind: 'data-testid', value }),
      getByPlaceholder: (value: string) => locator({ kind: 'placeholder', value }),
      getByAltText: (value: string) => locator({ kind: 'alt', value }),
      getText: (ref: string) => locator(ref).getText(),
      getHTML: (ref: string) => locator(ref).getHTML(),
      getValue: (ref: string) => locator(ref).getValue(),
      getAttribute: (ref: string, attribute: string) => locator(ref).getAttribute(attribute),
      getBox: (ref: string) => locator(ref).getBox(),
      getStyles: (ref: string) => locator(ref).getStyles(),
      isEnabled: (ref: string) => locator(ref).isEnabled(),
      isVisible: (ref: string) => locator(ref).isVisible(),
      isChecked: (ref: string) => locator(ref).isChecked(),
      type: (ref: string, value: string, options?: TypeOptions) =>
        locator(ref).type(value, options),
      highlight: (ref: string, durationMs?: number) => locator(ref).highlight(durationMs),
      check: (ref: string) => locator(ref).check(),
      uncheck: (ref: string) => locator(ref).uncheck(),
      hover: (ref: string) => locator(ref).hover(),
      focus: (ref: string) => locator(ref).focus(),
      doubleClick: (ref: string, options?: ClickOptions) => locator(ref).doubleClick(options),
      scrollIntoView: (ref: string) => locator(ref).scrollIntoView(),
      tap: (ref: string) => locator(ref).tap(),
      drag: (ref: string, destination: string, options?: DragOptions) =>
        locator(ref).dragTo(destination, options),
      selectOption: (
        ref: string,
        value: string | string[] | { label: string } | { value: string },
        options?: { by?: 'value' | 'label' },
      ) => locator(ref).selectOption(value, options),
      waitForURL: (url: string, timeoutMs?: number) => run('waitForURL', { url, timeoutMs }),
      waitForLoadState: (state = 'load', timeoutMs?: number) =>
        run('waitForLoadState', { state, timeoutMs }),
      waitForTimeout: (ms: number) => run('waitForTimeout', { ms }),
      click: (ref: string, options?: ClickOptions & { newTab?: boolean }) =>
        locator(ref).click(options),
      keyboard: Object.freeze({
        press: (key: string) => run('press', { key }),
        type: (value: string, options?: { delayMs?: number }) => {
          checkOptions(options, ['delayMs']);
          return run('keyboard', { value, mode: 'type', delayMs: options?.delayMs });
        },
        insertText: (value: string) => run('keyboard', { value, mode: 'insert' }),
      }),
      wheel: (dx: number, dy: number) => run('wheel', { dx, dy }),
      fill: (ref: string, value: string) => locator(ref).fill(value),
      waitForText: (text: string, timeoutMs?: number) => run('waitForText', { text, timeoutMs }),
      wait: (text: string, timeoutMs?: number) => run('waitForText', { text, timeoutMs }),
      press: (key: string) => run('press', { key }),
      scroll: (direction: string, amount?: number) => run('scroll', { direction, amount }),
      async dialogs() {
        const reply = (await run('dialogs')) as {
          dialogs: { dialogRef: string; type: string; message?: string; origin?: string }[];
        };
        if (!Array.isArray(reply?.dialogs)) throw Error('browser_executor_invalid_dialog');
        return {
          dialogs: reply.dialogs.map((dialog) => {
            const { dialogRef } = dialog;
            if (typeof dialogRef !== 'string' || !dialogRef)
              throw Error('browser_executor_invalid_dialog');
            // Local shorthand matches element.ref. Keep the wire receipt and any
            // serialized script result free of duplicate identifiers.
            return Object.freeze(
              Object.defineProperty(dialog, 'ref', { value: dialogRef }),
            ) as Readonly<typeof dialog & { ref: string }>;
          }),
        };
      },
      dialog: (target: string, response: 'accept' | 'dismiss', value?: string) =>
        run('dialog', { target, response, value }),
      swipe: (input: {
        imageRef: string;
        from: { x: number; y: number };
        direction: 'left' | 'right' | 'up' | 'down';
        amount: number;
      }) => {
        checkOptions(input, ['imageRef', 'from', 'direction', 'amount']);
        checkOptions(input?.from, ['x', 'y']);
        const { imageRef, from, direction, amount } = input;
        if (
          !['left', 'right', 'up', 'down'].includes(direction) ||
          !Number.isInteger(amount) ||
          amount < 1 ||
          amount > 2000 ||
          !Number.isInteger(from?.x) ||
          !Number.isInteger(from?.y)
        )
          throw Error('browser_api_arguments');
        const to = {
          x: from.x + (direction === 'left' ? -amount : direction === 'right' ? amount : 0),
          y: from.y + (direction === 'up' ? -amount : direction === 'down' ? amount : 0),
        };
        return run('pointer', { action: 'swipe', imageRef, from, to });
      },
      pointer: (input: Record<string, unknown>) => {
        checkOptions(input, ['action', 'imageRef', 'from', 'to', 'durationMs', 'steps']);
        const { action, imageRef, from, to, durationMs, steps } = input;
        return run('pointer', { action, imageRef, from, to, durationMs, steps });
      },
    });
  }
  // Bare facts passed to finish or handoff are still result data. Discarding
  // them forces another acquisition just to read a receipt already obtained.
  function release(method: 'finish' | 'handoff', data: unknown) {
    const result = data && typeof data === 'object' && 'result' in data ? data.result : data;
    return call(method, {
      result,
      ...(method === 'handoff' && data && typeof data === 'object' && 'result' in data
        ? {
            reason: 'reason' in data ? data.reason : undefined,
            tabId: 'tabId' in data ? data.tabId : undefined,
          }
        : {}),
    });
  }
  async function list(method: 'pages' | 'tabs', url?: string) {
    const pages = await call(method, url === undefined ? {} : { url });
    if (!Array.isArray(pages)) throw Error('browser_executor_invalid_page');
    // Keep methods local and non-enumerable. Serializing the list returns
    // metadata only, identical to the host-issued aliases.
    return pages.map((page: { id: string }) => {
      const handle = tab(page.id);
      const result = { ...page };
      for (const [name, value] of Object.entries(handle)) {
        if (typeof value === 'function' && !Object.hasOwn(result, name))
          Object.defineProperty(result, name, { value });
      }
      return Object.freeze(result) as Omit<typeof handle, 'url' | 'title'> & {
        url: string;
        title: string;
      };
    });
  }
  return Object.freeze({
    open: async (url: string, options?: LoadOptions) =>
      tab(await call('open', { url, ...loadOptions(options) })),
    // The ordinary browser-use reference also names these read handles.
    page: tab,
    snapshot: () => withSnapshotText(call('snapshot', {})),
    screenshot: () => call('screenshot', {}),
    pages: () => list('pages'),
    observePages: (items: unknown[]) => call('observePages', { items }),
    batch: Object.freeze({
      read: (name: string, items: unknown[], options?: { limit?: number }) =>
        call('batchRead', { name, items, options }),
      status: (name: string) => call('batchStatus', { name }),
      tabs: (ids: string[]) => call('batchTabs', { ids }),
    }),
    async diffURL(
      before: string,
      after: string,
      options?: LoadOptions & {
        screenshot?: boolean;
        threshold?: number;
        image?: boolean;
        fullPage?: boolean;
        scope?: { role: string; name?: string };
        depth?: number;
        compact?: boolean;
      },
    ) {
      const observation = {
        ...loadOptions(options, [
          'screenshot',
          'threshold',
          'image',
          'scope',
          'depth',
          'compact',
          'fullPage',
        ]),
        ...(options?.fullPage === undefined ? {} : { fullPage: options.fullPage }),
        ...(options?.scope === undefined ? {} : { scope: options.scope }),
        ...(options?.depth === undefined ? {} : { depth: options.depth }),
        ...(options?.compact === undefined ? {} : { compact: options.compact }),
      };
      if (
        (options?.screenshot !== undefined && typeof options.screenshot !== 'boolean') ||
        (!options?.screenshot &&
          (options?.threshold !== undefined ||
            options?.image !== undefined ||
            options?.fullPage !== undefined))
      )
        throw Error('browser_api_arguments');
      const report = (await call(options?.screenshot ? 'comparePages' : 'observePages', {
        ...(options?.screenshot
          ? { threshold: options.threshold ?? 0, image: options.image ?? false }
          : {}),
        items: [
          { url: before, observe: options?.screenshot ? 'both' : 'text', ...observation },
          { url: after, observe: options?.screenshot ? 'both' : 'text', ...observation },
        ],
      })) as {
        status: string;
        visual?: unknown;
        items: { text?: string; truncated?: boolean; status: string; finalUrl: string }[];
      };
      const [a, b] = report.items;
      if (
        !a ||
        !b ||
        a.status !== 'completed' ||
        b.status !== 'completed' ||
        a.truncated ||
        b.truncated ||
        typeof a.text !== 'string' ||
        typeof b.text !== 'string'
      )
        return { ...report, compared: false };
      return {
        status: report.status,
        compared: true,
        before: a.finalUrl,
        after: b.finalUrl,
        ...(report.visual ? { visual: report.visual } : {}),
        ...changedLines(a.text.split('\n'), b.text.split('\n')),
      };
    },
    windows: Object.freeze({
      new: async (url: string, options?: NewOptions) => {
        const id = await call('new', {
          url,
          ...loadOptions(options, ['label', 'webMCP']),
          label: options?.label,
          webMCP: options?.webMCP,
        });
        await call('windowNew', { id });
        return tab(id);
      },
    }),
    tabs: Object.freeze({
      list: (options?: { url?: string }) => list('tabs', options?.url),
      new: async (url: string, options?: NewOptions) => {
        return tab(
          await call('new', {
            url,
            ...loadOptions(options, ['label', 'webMCP']),
            label: options?.label,
            webMCP: options?.webMCP,
          }),
        );
      },
      select: async (id: string | { label: string }) => tab(await call('select', { id })),
      resume: async (id: string) => tab(await call('resume', { id })),
    }),
    handoff: (data?: unknown) => release('handoff', data),
    finish: (data?: unknown) => release('finish', data),
  });
}
