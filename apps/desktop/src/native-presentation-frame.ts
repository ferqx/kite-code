/** Yield through a rendering opportunity for the retained page. */
export function afterNativePresentation(view: Window): Promise<void> {
  if (view.document.hidden || typeof view.requestAnimationFrame !== 'function')
    return Promise.resolve();
  return new Promise((resolve) => {
    let frame: number | undefined;
    let task: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      if (task !== undefined) clearTimeout(task);
      clearTimeout(deadline);
      resolve();
    };
    // A window can become hidden after admission and stop delivering frames.
    const deadline = setTimeout(finish, 100);
    frame = view.requestAnimationFrame(() => {
      frame = undefined;
      // RAF precedes paint. The following task lets the pending frame render.
      task = setTimeout(finish, 0);
    });
  });
}
