import type { Json } from '../../extensions';
import type { BrowserCommand, BrowserControlOperation } from './types';

// Only validated business fields cross the page transport. Never forward the
// script's request object, operation scope, or internal observation sequence.
export function nativePageCommand(
  command: BrowserCommand | BrowserControlOperation,
  interactive: boolean,
): Record<string, Json> {
  const action = command.action;
  const selector = 'ref' in command ? '@' + command.ref.replace(/^@/, '') : '';
  switch (command.action) {
    case 'closeTab':
    case 'windowNew':
      return { action, navigation: command.navigation };
    case 'tabKeep':
      return {
        action,
        navigation: command.navigation,
        mode: command.mode,
        timeoutMs: command.timeoutMs,
      };
    case 'webMcpInvoke':
      return {
        action,
        navigation: command.navigation,
        name: command.name,
        input: { ...command.input },
      };
    case 'webMcpResult':
    case 'webMcpCancel':
      return {
        action,
        navigation: command.navigation,
        handle: command.handle,
        timeoutMs: command.timeoutMs,
      };
    case 'navigate':
      return {
        action,
        url: command.url,
        waitUntil: 'domcontentloaded',
        ...(command.expectedPage ? { expectedPage: { ...command.expectedPage } } : {}),
      };
    case 'snapshot':
      return { action, interactive };
    case 'scroll':
      return {
        action,
        direction: command.direction,
        amount: command.amount,
        ...(selector ? { selector } : {}),
      };
    case 'wheel':
      return { action, dx: command.dx, dy: command.dy };
    case 'highlight':
      return { action, selector, durationMs: command.durationMs };
    case 'keyboard':
      return {
        action,
        selector,
        mode: command.mode,
        value: command.value,
        ...(command.delayMs !== undefined ? { delayMs: command.delayMs } : {}),
      };
    case 'type':
      return {
        action,
        selector,
        value: command.value,
        ...(command.clear !== undefined ? { clear: command.clear } : {}),
        ...(command.delayMs !== undefined ? { delayMs: command.delayMs } : {}),
      };
    case 'fill':
    case 'setvalue':
      return { action, selector, value: command.value };
    case 'click':
    case 'dblclick':
      return {
        action,
        selector,
        ...('button' in command && command.button ? { button: command.button } : {}),
        ...('modifiers' in command && command.modifiers ? { modifiers: command.modifiers } : {}),
      };
    case 'upload':
    case 'tap':
    case 'focus':
    case 'scrollintoview':
    case 'hover':
    case 'check':
    case 'uncheck':
      return { action, selector };
    case 'drag':
      return {
        action,
        selector,
        target: '@' + command.targetRef.replace(/^@/, ''),
        ...(command.steps !== undefined ? { steps: command.steps } : {}),
        ...(command.durationMs !== undefined ? { durationMs: command.durationMs } : {}),
      };
    case 'select':
      return {
        action,
        selector,
        values: command.values,
        ...(command.by ? { by: command.by } : {}),
      };
    case 'press':
      return { action, key: command.key };
    case 'inspect':
      return {
        action,
        selector,
        property: command.property,
        ...(command.attribute ? { attribute: command.attribute } : {}),
      };
    case 'locate':
      return { action, attribute: command.attribute, value: command.value };
    case 'frame':
      return { action, target: { ...command.target } };
    case 'a11y':
      return { action, ...(command.options ? { options: command.options } : {}) };
    case 'download':
      return { action, selector, timeoutMs: command.timeoutMs };
    case 'waitForDownload':
      return { action, downloadId: command.downloadId, timeoutMs: command.timeoutMs };
    case 'pageImage':
      if (command.kind === 'element')
        return { action, kind: 'element', selector, navigation: command.navigation, format: 'png' };
      return {
        action,
        navigation: command.navigation,
        kind: command.kind,
        format: command.format,
        ...(command.quality === undefined ? {} : { quality: command.quality }),
      };
    case 'frameRead':
    case 'frameInput':
      return {
        action,
        token: command.token,
        locator: { ...command.locator },
        command: { ...command.command },
      };
    case 'wait':
      return { action, text: command.text, timeout: command.timeoutMs };
    case 'waitFor':
      return { action, condition: command.condition, timeout: command.timeoutMs };
    default:
      return { action };
  }
}
