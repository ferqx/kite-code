export function isBrowserOrchestrator(id: string | undefined, version: string | undefined) {
  return version === '1' && id === 'browser.execute';
}

/** Existing-page operations that can proceed while an approved plan recovers progress. */
export function isBrowserObservationOrReleaseTool(
  id: string | undefined,
  version: string | undefined,
  _input: unknown,
): boolean {
  if (version !== '1') return false;
  switch (id) {
    case 'browser.snapshot':
    case 'browser.image':
    case 'browser.close':
    case 'browser.request_human':
      return true;
    default:
      return false;
  }
}
