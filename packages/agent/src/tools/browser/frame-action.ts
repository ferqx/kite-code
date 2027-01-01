import type { Json } from '../../extensions';

type Locator = { role: string; name?: string } | { kind: 'label'; value: string };
type Read =
  | {
      action:
        | 'count'
        | 'isEnabled'
        | 'isVisible'
        | 'isChecked'
        | 'getText'
        | 'getValue'
        | 'getStyles'
        | 'getBox';
    }
  | { action: 'getAttribute'; attribute: string };
type Input =
  | { action: 'click' | 'check' | 'uncheck' }
  | { action: 'fill' | 'type'; value: string }
  | { action: 'select'; values: string[]; by?: 'label' | 'value' };
export type FrameOperation =
  | { action: 'frameRead'; token: string; locator: Locator; command: Read }
  | { action: 'frameInput'; token: string; locator: Locator; command: Input };

const text = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength });
const object = (properties: Record<string, Json>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const scoped = (input: boolean) => ({
  token: { ...text(128), pattern: '^[A-Za-z0-9_.-]+$' },
  locator: {
    oneOf: [
      object({ role: text(128), name: text(1000) }, input ? ['role', 'name'] : ['role']),
      object({ kind: { const: 'label' }, value: text(1000) }),
    ],
  },
});
export const frameSchemas = [
  object({
    action: { const: 'frameRead' },
    ...scoped(false),
    command: {
      oneOf: [
        object({
          action: {
            enum: [
              'count',
              'isEnabled',
              'isVisible',
              'isChecked',
              'getText',
              'getValue',
              'getStyles',
              'getBox',
            ],
          },
        }),
        object({ action: { const: 'getAttribute' }, attribute: text(64) }),
      ],
    },
  }),
  object({
    action: { const: 'frameInput' },
    ...scoped(true),
    command: {
      oneOf: [
        object({ action: { enum: ['click', 'check', 'uncheck'] } }),
        object({ action: { const: 'fill' }, value: text(16384, 0) }),
        object({ action: { const: 'type' }, value: text(16384) }),
        object(
          {
            action: { const: 'select' },
            values: {
              type: 'array',
              minItems: 1,
              maxItems: 16,
              uniqueItems: true,
              items: text(1024, 0),
            },
            by: { enum: ['label', 'value'] },
          },
          ['action', 'values'],
        ),
      ],
    },
  }),
];

// The operation class cannot be chosen by a caller to disguise a mutation.
export function frameActionKind(command: Json | undefined) {
  if (!command || typeof command !== 'object' || Array.isArray(command)) return;
  if (typeof command.action !== 'string') return;
  if (
    [
      'count',
      'isEnabled',
      'isVisible',
      'isChecked',
      'getText',
      'getValue',
      'getAttribute',
      'getStyles',
      'getBox',
    ].includes(command.action)
  )
    return 'frameRead';
  if (['click', 'fill', 'type', 'check', 'uncheck', 'select'].includes(command.action))
    return 'frameInput';
  return undefined;
}
