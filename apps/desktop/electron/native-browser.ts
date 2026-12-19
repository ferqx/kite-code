import { createPageContext } from './browser/create-page-context';
import { createTabFactory } from './browser/create-tab-factory';
import { registerPages } from './browser/register-pages';

/** Fixed application UI; Main owns the exact, isolated real pages and native geometry. */
export function registerNativeBrowserIpc(
  ...args: Parameters<typeof createPageContext>
): () => void {
  const pageContext = createPageContext(...args);
  const tabFactory = createTabFactory(pageContext, () => pageRegistration);
  const pageRegistration = registerPages(pageContext, tabFactory);
  return pageRegistration.dispose;
}
