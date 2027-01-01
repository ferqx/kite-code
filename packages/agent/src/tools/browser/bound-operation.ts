import type { Json } from '../../extensions';
import { browserWaitDefaultMs } from './page-api';

type Binding = { refs: Map<string, { ref: string; seq: string }>; images?: Map<string, string> };
type Checks = {
  inputString: (value: unknown, limit: number) => string;
  object: (value: unknown) => Record<string, Json>;
  invalid: (code: string) => Error;
};
// Map only the arguments allowed for this particular method. Neither a
// caller-supplied operation nor an arbitrary selector reaches the controller.
export function boundOperation(
  page: Binding,
  seq: string,
  method: string,
  positional: Json[],
  { inputString, object, invalid }: Checks,
) {
  if (
    [
      'press',
      'closeTab',
      'windowNew',
      'tabKeep',
      'webMcpInvoke',
      'webMcpResult',
      'webMcpCancel',
      'modifiedClick',
      'keyboard',
      'highlight',
      'wheel',
      'elementScroll',
      'select',
      'hover',
      'check',
      'uncheck',
      'setvalue',
      'inspect',
      'locate',
      'focus',
      'type',
      'scrollintoview',
      'drag',
      'dblclick',
      'tap',
      'waitFor',
      'a11y',
      'webMcpList',
      'frame',
      'frameRead',
      'frameInput',
      'back',
      'forward',
      'reload',
      'wait',
      'dialogs',
      'dialog',
      'pointer',
    ].includes(method)
  ) {
    const operation: Record<string, Json> = {
      action: method === 'modifiedClick' ? 'click' : method === 'elementScroll' ? 'scroll' : method,
    };
    if (method === 'a11y' && positional[0] !== undefined) operation.options = positional[0]!;
    else if (method === 'closeTab' || method === 'windowNew') operation.navigation = positional[0]!;
    else if (['tabKeep', 'webMcpInvoke', 'webMcpResult', 'webMcpCancel'].includes(method)) {
      operation.navigation = positional[0]!;
      const input = object(positional[1]);
      if (method === 'tabKeep') {
        operation.mode = input.mode!;
        operation.timeoutMs = input.timeoutMs!;
      } else if (method === 'webMcpInvoke') {
        operation.name = input.name!;
        operation.input = input.input!;
      } else {
        operation.handle = input.handle!;
        operation.timeoutMs = input.timeoutMs!;
      }
    } else if (method === 'press') operation.key = inputString(positional[0], 96);
    else if (method === 'wheel') {
      operation.dx = positional[0]!;
      operation.dy = positional[1]!;
    } else if (
      [
        'modifiedClick',
        'keyboard',
        'highlight',
        'elementScroll',
        'hover',
        'select',
        'check',
        'uncheck',
        'setvalue',
        'focus',
        'dblclick',
        'tap',
        'scrollintoview',
        'type',
        'drag',
        'inspect',
      ].includes(method)
    ) {
      const element = page.refs.get(inputString(positional[0], 128));
      if (!element || element.seq !== seq) throw invalid('browser_stale_element');
      Object.assign(operation, element);
      if (method === 'select') {
        operation.values = Array.isArray(positional[1]) ? positional[1] : [positional[1]!];
        if (positional[2] !== undefined) operation.by = positional[2];
      } else if (
        (method === 'modifiedClick' || method === 'dblclick') &&
        positional[1] !== undefined
      ) {
        operation.button = positional[1]!;
        operation.modifiers = positional[2]!;
      } else if (method === 'elementScroll') {
        operation.direction = positional[1]!;
        operation.amount = positional[2]!;
      } else if (method === 'highlight') operation.durationMs = positional[1]!;
      else if (method === 'keyboard') {
        operation.value = positional[1]!;
        operation.mode = positional[2]!;
        if (positional[3] !== undefined) operation.delayMs = positional[3];
      } else if (method === 'setvalue' || method === 'type') {
        operation.value = positional[1]!;
        if (method === 'type' && positional[2] !== undefined) {
          operation.clear = positional[2];
          operation.delayMs = positional[3]!;
        }
      } else if (method === 'drag') {
        const target = page.refs.get(inputString(positional[1], 128));
        if (!target || target.seq !== element.seq || target.ref === element.ref)
          throw invalid('browser_stale_element');
        operation.targetRef = target.ref;
        if (positional[2] !== undefined) {
          operation.steps = positional[2];
          operation.durationMs = positional[3]!;
        }
      } else if (method === 'inspect') {
        operation.property = positional[1]!;
        if (positional[2] !== undefined) operation.attribute = positional[2];
      }
    } else if (method === 'frameRead' || method === 'frameInput') {
      operation.token = positional[0]!;
      operation.locator = positional[1]!;
      operation.command = positional[2]!;
    } else if (method === 'frame') {
      operation.target = positional[0]!;
    } else if (method === 'locate') {
      operation.seq = seq;
      operation.attribute = positional[0]!;
      operation.value = positional[1]!;
    } else if (method === 'waitFor') {
      operation.condition = positional[0]!;
      operation.timeoutMs = positional[1] ?? browserWaitDefaultMs;
    } else if (method === 'wait') {
      operation.text = inputString(positional[0], 1024);
      operation.timeoutMs = positional[1] ?? browserWaitDefaultMs;
    } else if (method === 'dialog') {
      operation.dialogRef = inputString(positional[0], 128);
      operation.response = positional[1]!;
      if (positional[2] !== undefined) operation.value = positional[2];
    } else if (method === 'pointer') {
      let value: Record<string, Json>;
      try {
        value = object(positional[0]);
      } catch {
        throw invalid('browser_api_arguments');
      }
      const basis = page.images?.get(inputString(value.imageRef, 256));
      if (!basis) throw invalid('browser_image_stale');
      Object.assign(operation, {
        imageRef: basis,
        kind: value.kind,
        from: value.from,
        ...(value.to ? { to: value.to } : {}),
        ...(value.steps !== undefined ? { steps: value.steps, durationMs: value.durationMs } : {}),
      });
      page.images!.delete(String(value.imageRef));
    }

    return operation;
  }
  return undefined;
}
