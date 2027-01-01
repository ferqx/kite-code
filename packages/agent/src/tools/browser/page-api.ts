import type { Json, ToolDefinition } from '../../extensions';
import { AgentError } from '../../storage/types';
import { frameSchemas } from './frame-action';
import { publishPageOutput } from './receipt-artifact';
import type { BrowserController, BrowserControlOperation, BrowserObservationPage } from './types';

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const identity = { ...text(128), pattern: '^[A-Za-z0-9_.-]+$' };
const ref = { ...text(16), pattern: '^@?e[1-9][0-9]{0,12}$' };
const seq = { type: 'string', pattern: '^(0|[1-9][0-9]{0,18})$' };
const object = (properties: Record<string, Json>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
export const browserPressKeyPattern =
  '^(?:(?:Control|Meta|Alt|Shift)\\+){0,3}(?:Enter|Tab|Escape|Backspace|Delete|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Space|[a-zA-Z0-9])$';
export const browserWaitDefaultMs = 180_000;
export const browserWaitMaximumMs = 300_000;
export const browserBatchImageLimit = 4;

export function sameObservationPage(before: BrowserObservationPage, after: BrowserObservationPage) {
  return before.navigation === after.navigation && before.url === after.url;
}

export function browserUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new AgentError('browser_url_invalid');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new AgentError('browser_url_denied');
  return parsed.href;
}

/** Fixed agent-browser 0.45.1 actions.rs: press/key, hover/selector,
 * select/selector+values, wait/text+timeout, and back/forward/reload.
 * https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/actions.rs */
export function createBrowserControlTool(controller: BrowserController): ToolDefinition {
  return {
    id: 'browser.control',
    version: '1',
    model: { name: 'browser_control', hidden: true },
    description:
      'Internal exact-page operations for the isolated browser execution API. Every call independently passes the original Tool permission and cancellation gates. No raw selector, script or endpoint. Pointer coordinates require the exact formal image proof, and dialogs require the current host-issued identity.',
    inputSchema: object({
      browserId: identity,
      generation: identity,
      operation: {
        oneOf: [
          ...frameSchemas,
          object({
            action: { const: 'pageImage' },
            kind: { const: 'element' },
            format: { const: 'png' },
            ref,
            seq,
            navigation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          }),
          object({ action: { const: 'upload' }, ref, seq }),
          object({
            action: { const: 'download' },
            ref,
            seq,
            timeoutMs: { type: 'integer', minimum: 1, maximum: 20000 },
          }),
          object({
            action: { const: 'waitForDownload' },
            downloadId: identity,
            timeoutMs: { type: 'integer', minimum: 1, maximum: 20000 },
          }),
          object(
            {
              action: { const: 'pageImage' },
              kind: { enum: ['full', 'viewport', 'annotated'] },
              navigation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
              format: { enum: ['png', 'jpeg'] },
              quality: { type: 'integer', minimum: 1, maximum: 100 },
            },
            ['action', 'kind', 'navigation', 'format'],
          ),
          object({
            action: { const: 'pdf' },
            navigation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          }),
          object({
            action: {
              enum: ['snapshot', 'capture', 'back', 'forward', 'reload', 'dialogs', 'webMcpList'],
            },
          }),
          object(
            {
              action: { const: 'a11y' },
              options: object(
                {
                  scope: object({ role: text(128), name: text(1000) }, ['role']),
                  frameToken: identity,
                  tags: {
                    type: 'array',
                    items: { enum: ['names', 'headings', 'landmarks', 'document'] },
                    minItems: 1,
                    maxItems: 4,
                    uniqueItems: true,
                  },
                  rules: {
                    type: 'array',
                    items: text(48),
                    minItems: 1,
                    maxItems: 9,
                    uniqueItems: true,
                  },
                },
                [],
              ),
            },
            ['action'],
          ),
          object({
            action: { const: 'press' },
            key: { ...text(96), pattern: browserPressKeyPattern },
          }),
          object({
            action: { const: 'closeTab' },
            navigation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          }),
          object({
            action: { const: 'windowNew' },
            navigation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          }),
          object({
            action: { const: 'tabKeep' },
            navigation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            mode: { enum: ['live', 'throttled', 'frozen'] },
            timeoutMs: { type: 'integer', minimum: 100, maximum: 60000 },
          }),
          object({
            action: { const: 'webMcpInvoke' },
            navigation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            name: text(40),
            input: { type: 'object', maxProperties: 8, additionalProperties: text(160) },
          }),
          object({
            action: { enum: ['webMcpResult', 'webMcpCancel'] },
            navigation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            handle: identity,
            timeoutMs: { type: 'integer', minimum: 1, maximum: 15000 },
          }),
          object({ action: { enum: ['hover', 'focus', 'scrollintoview', 'tap'] }, ref, seq }),
          object(
            {
              action: { enum: ['click', 'dblclick'] },
              ref,
              seq,
              button: { enum: ['left', 'middle', 'right'] },
              modifiers: {
                type: 'array',
                maxItems: 4,
                uniqueItems: true,
                items: { enum: ['Control', 'Alt', 'Shift', 'Meta'] },
              },
            },
            ['action', 'ref', 'seq'],
          ),
          object(
            {
              action: { const: 'type' },
              ref,
              seq,
              value: text(16384),
              clear: { type: 'boolean' },
              delayMs: { type: 'integer', minimum: 0, maximum: 1000 },
            },
            ['action', 'ref', 'seq', 'value'],
          ),
          object(
            {
              action: { const: 'keyboard' },
              ref,
              seq,
              mode: { enum: ['type', 'insert'] },
              value: text(16384),
              delayMs: { type: 'integer', minimum: 0, maximum: 1000 },
            },
            ['action', 'ref', 'seq', 'mode', 'value'],
          ),
          object({
            action: { const: 'highlight' },
            ref,
            seq,
            durationMs: { type: 'integer', minimum: 100, maximum: 5000 },
          }),
          object({
            action: { const: 'scroll' },
            ref,
            seq,
            direction: { enum: ['up', 'down', 'left', 'right'] },
            amount: { type: 'integer', minimum: 1, maximum: 2000 },
          }),
          object({
            action: { const: 'wheel' },
            dx: { type: 'integer', minimum: -2000, maximum: 2000 },
            dy: { type: 'integer', minimum: -2000, maximum: 2000 },
          }),
          object(
            {
              action: { const: 'drag' },
              ref,
              seq,
              targetRef: ref,
              steps: { type: 'integer', minimum: 1, maximum: 24 },
              durationMs: { type: 'integer', minimum: 0, maximum: 2000 },
            },
            ['action', 'ref', 'seq', 'targetRef'],
          ),
          object({
            action: { const: 'frame' },
            target: {
              oneOf: [
                object({ name: text(512) }),
                object({ url: text(8192) }),
                object({ parentToken: identity, name: text(512) }),
                object({ parentToken: identity, url: text(8192) }),
                object({
                  parentToken: identity,
                  token: { type: 'string', pattern: '^frame-[a-f0-9-]{36}$' },
                }),
                object({ token: identity }),
              ],
            },
          }),
          object(
            {
              action: { const: 'inspect' },
              ref,
              seq,
              property: {
                enum: [
                  'isVisible',
                  'isEnabled',
                  'isChecked',
                  'getBox',
                  'getStyles',
                  'getAttribute',
                  'getText',
                  'getHTML',
                  'getValue',
                ],
              },
              attribute: text(64),
            },
            ['action', 'ref', 'seq', 'property'],
          ),
          object({
            action: { const: 'locate' },
            seq,
            attribute: { enum: ['placeholder', 'alt', 'title', 'data-testid', 'focused'] },
            value: text(1000),
          }),
          object({
            action: { const: 'waitFor' },
            timeoutMs: { type: 'integer', minimum: 1, maximum: browserWaitMaximumMs },
            condition: {
              oneOf: [
                object({ kind: { const: 'url' }, url: text(8192) }),
                object({
                  kind: { const: 'load' },
                  state: { enum: ['domcontentloaded', 'load', 'networkidle'] },
                }),
                object({
                  kind: { const: 'delay' },
                  ms: { type: 'integer', minimum: 1, maximum: browserWaitMaximumMs },
                }),
                object({
                  kind: { const: 'element' },
                  state: { enum: ['visible', 'hidden', 'attached', 'detached'] },
                  locator: {
                    oneOf: [
                      object(
                        {
                          role: text(128),
                          name: text(1000),
                          exact: { type: 'boolean' },
                          index: { type: 'integer', minimum: -1, maximum: 199 },
                        },
                        ['role'],
                      ),
                      object(
                        {
                          kind: {
                            enum: ['label', 'text', 'placeholder', 'title', 'alt', 'data-testid'],
                          },
                          value: text(1000),
                          exact: { type: 'boolean' },
                          index: { type: 'integer', minimum: -1, maximum: 199 },
                        },
                        ['kind', 'value'],
                      ),
                    ],
                  },
                }),
              ],
            },
          }),
          object({ action: { enum: ['check', 'uncheck'] }, ref, seq }),
          object({
            action: { const: 'setvalue' },
            ref,
            seq,
            value: { type: 'string', maxLength: 16384 },
          }),
          object(
            {
              action: { const: 'select' },
              ref,
              seq,
              by: { enum: ['label', 'value'] },
              values: {
                type: 'array',
                minItems: 1,
                maxItems: 16,
                items: { type: 'string', maxLength: 1024 },
              },
            },
            ['action', 'ref', 'seq', 'values'],
          ),
          object({
            action: { const: 'wait' },
            text: text(1024),
            timeoutMs: { type: 'integer', minimum: 1, maximum: browserWaitMaximumMs },
          }),
          object(
            {
              action: { const: 'dialog' },
              dialogRef: identity,
              response: { enum: ['accept', 'dismiss'] },
              value: { type: 'string', maxLength: 512 },
            },
            ['action', 'dialogRef', 'response'],
          ),
          object({
            action: { const: 'pointer' },
            imageRef: identity,
            kind: { enum: ['click', 'move', 'tap'] },
            from: object({
              x: { type: 'number', minimum: 0, maximum: 1920 },
              y: { type: 'number', minimum: 0, maximum: 1080 },
            }),
          }),
          object({
            action: { const: 'pointer' },
            imageRef: identity,
            kind: { enum: ['drag', 'swipe', 'move'] },
            steps: { type: 'integer', minimum: 1, maximum: 24 },
            durationMs: { type: 'integer', minimum: 0, maximum: 2000 },
            from: object({
              x: { type: 'number', minimum: 0, maximum: 1920 },
              y: { type: 'number', minimum: 0, maximum: 1080 },
            }),
            to: object({
              x: { type: 'number', minimum: 0, maximum: 1920 },
              y: { type: 'number', minimum: 0, maximum: 1080 },
            }),
          }),
          object({
            action: { const: 'pointer' },
            imageRef: identity,
            kind: { enum: ['drag', 'swipe'] },
            from: object({
              x: { type: 'number', minimum: 0, maximum: 1920 },
              y: { type: 'number', minimum: 0, maximum: 1080 },
            }),
            to: object({
              x: { type: 'number', minimum: 0, maximum: 1920 },
              y: { type: 'number', minimum: 0, maximum: 1080 },
            }),
          }),
        ],
      },
    }),
    async execute(input, context) {
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new AgentError('invalid_browser_arguments');
      if (!controller.control) return { outcome: 'failed', content: 'browser_control_unavailable' };
      const operation = input.operation;
      if (
        operation &&
        typeof operation === 'object' &&
        !Array.isArray(operation) &&
        operation.action === 'pdf'
      ) {
        const navigation = operation.navigation;
        if (
          !controller.pdf ||
          !context.artifacts ||
          typeof navigation !== 'number' ||
          !Number.isSafeInteger(navigation) ||
          navigation < 0
        )
          return { outcome: 'failed', content: 'browser_page_pdf_unavailable' };
        let content: Uint8Array;
        try {
          content = await controller.pdf(
            context.sessionId,
            { browserId: String(input.browserId), generation: String(input.generation) },
            navigation,
            context.signal,
          );
        } catch (error) {
          if (context.signal.aborted)
            return { outcome: 'cancelled', content: 'browser_page_pdf_cancelled' };
          return {
            outcome: 'failed',
            content:
              error instanceof Error && /^browser_[a-z_]+$/.test(error.message)
                ? error.message
                : 'browser_page_pdf_unavailable',
          };
        }
        context.signal.throwIfAborted();
        const ref = await context.artifacts.publish({
          key: 'browser-page-pdf',
          mediaType: 'application/pdf',
          content,
        });
        return { outcome: 'succeeded', content: 'page.pdf', artifactRefs: [ref] };
      }
      const command = operation as unknown as BrowserControlOperation;
      const evidence =
        command?.action === 'download' ||
        command?.action === 'waitForDownload' ||
        command?.action === 'pageImage';
      if (evidence && !context.artifacts)
        return { outcome: 'failed', content: 'browser_output_unavailable' };
      const result = await controller.control(
        context.sessionId,
        { browserId: String(input.browserId), generation: String(input.generation) },
        input.operation as unknown as BrowserControlOperation,
        context.signal,
      );
      if (!evidence) return result;
      try {
        return await publishPageOutput(
          result,
          command.action === 'pageImage',
          context,
          command.action === 'pageImage' && command.kind === 'element',
        );
      } catch {
        return {
          outcome: context.signal.aborted ? 'cancelled' : 'failed',
          content: 'browser_output_invalid',
        };
      }
    },
  };
}
