import type { BrowserControlLease } from './browser-lease';
import type { BrowserPageFailure, HostedBrowserPage } from './browser-page-host';
import { movePointerPath, parsePointerPath } from './browser-pointer-path';

export async function sendBrowserPointer(
  page: HostedBrowserPage,
  lease: BrowserControlLease,
  input: Record<string, unknown>,
  hostError: (code: string) => Error,
  isOwner: () => boolean,
  paint: () => void,
  signal?: AbortSignal,
  boundary?: { kind: BrowserPageFailure['kind'] },
) {
  const invalid = () => {
    throw hostError('browser_page_pointer_invalid');
  };

  const { from, to, path, steps, durationMs } = parsePointerPath(input, invalid);
  const raw = page.port.captureMeta();
  const metadata =
    raw && typeof raw === 'object' ? (raw as { metadata?: unknown }).metadata : undefined;
  const proof =
    metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : {};
  if (
    page.pointerBusy ||
    page.pressed ||
    !page.port.validateCapture ||
    page.dialog ||
    page.control.phase !== 'agent' ||
    proof.captureId !== input.captureId ||
    page.consumedCapture === input.captureId ||
    page.invalidCapture === input.captureId ||
    proof.navigation !== page.control.navigation ||
    !['width', 'height', 'imageWidth', 'imageHeight'].every(
      (key) =>
        typeof proof[key] === 'number' && Number.isFinite(proof[key]) && Number(proof[key]) > 0,
    )
  )
    throw hostError('browser_page_pointer_stale');
  if (
    [from, to].some(
      (value) => value.x >= Number(proof.imageWidth) || value.y >= Number(proof.imageHeight),
    )
  )
    return invalid();
  const css = (value: { x: number; y: number }) => ({
    x: (value.x * Number(proof.width)) / Number(proof.imageWidth),
    y: (value.y * Number(proof.height)) / Number(proof.imageHeight),
  });
  const start = css(from),
    end = css(to),
    read = page.control.observe(lease);
  page.pointerBusy = true;
  let dispatched = false;
  let touching = false;
  const current = () =>
    isOwner() &&
    page.port.alive() &&
    page.lease === lease &&
    read.current() &&
    page.control.phase === 'agent' &&
    page.siteGrant !== 'revoked' &&
    !page.dialog;
  const ready = () => !signal?.aborted && current() && page.invalidCapture !== input.captureId;
  const guard = async () => {
    if (
      !ready() ||
      !(await page.port.validateCapture!(
        String(input.captureId),
        touching && input.kind === 'swipe',
      )) ||
      !ready()
    )
      throw hostError('browser_page_pointer_stale');
  };
  const send = async (
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased' | 'touchStart' | 'touchMove' | 'touchEnd',
    position: { x: number; y: number },
    buttons: number,
  ) => {
    await guard();
    if (!ready()) throw hostError('browser_page_pointer_stale');
    const done = page.control.dispatch(lease, {
      ...position,
      phase: type === 'mousePressed' || type === 'touchStart' ? 'press' : 'move',
    });
    try {
      dispatched = true;
      if (type === 'mousePressed')
        page.pressed = { ...position, lease, navigation: page.control.navigation };
      if (type === 'mouseReleased') page.pressed = undefined;
      if (boundary) boundary.kind = 'effect_unknown';
      const touch = type.startsWith('touch');
      if (type === 'touchStart') touching = true;
      const result = touch
        ? page.port.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: type === 'touchEnd' ? [] : [{ ...position, id: 0 }],
          })
        : page.port.send('Input.dispatchMouseEvent', {
            type,
            ...position,
            button: input.kind === 'move' ? 'none' : 'left',
            buttons,
            clickCount: type === 'mouseMoved' ? 0 : 1,
          });
      paint();
      await result;
      if (type === 'touchEnd') touching = false;
      if ((touch || input.kind === 'move') && (!current() || signal?.aborted))
        throw hostError('browser_page_pointer_stale');
    } catch (error) {
      done(false);
      throw error;
    } finally {
      done();
      paint();
    }
  };
  try {
    await guard();
    if (page.consumedCapture === input.captureId) throw hostError('browser_page_pointer_stale');
    page.consumedCapture = String(input.captureId);
    const touch = input.kind === 'tap' || input.kind === 'swipe';
    if (touch) await send('touchStart', start, 0);
    else {
      await send('mouseMoved', start, 0);
      if (input.kind !== 'move') await send('mousePressed', start, 1);
    }
    if (path)
      await movePointerPath(start, end, steps, durationMs, signal, (position) =>
        send(touch ? 'touchMove' : 'mouseMoved', position, input.kind === 'move' ? 0 : 1),
      );
    if (input.kind !== 'move') await send(touch ? 'touchEnd' : 'mouseReleased', end, 0);
    return { dispatched: true };
  } catch (error) {
    if (!dispatched) throw error;
    // The original observation remains reserved until cleanup completes.
    // A cancel never commits a tap or targets a replacement document.
    if (touching && current()) {
      try {
        await page.port.send('Input.dispatchTouchEvent', {
          type: 'touchCancel',
          touchPoints: [],
        });
      } catch {
        // A lost cancellation receipt cannot make this gesture retryable.
      }
    }
    page.control.fail();
    paint();
    throw hostError('browser_page_pointer_outcome_unknown');
  } finally {
    page.pointerBusy = false;
    read.finish();
  }
}
