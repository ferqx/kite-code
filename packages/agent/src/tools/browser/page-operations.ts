import type { Json } from '../../extensions';
import type { BrowserCodeResult } from './execute';
import { browserBatchImageLimit, browserUrl, sameObservationPage } from './page-api';
import { type ObservationTree, scriptObservation, scriptPageMetadata } from './script-observations';
import type { BrowserObservationPage } from './types';

export type BrowserPageOperation =
  | 'navigate'
  | 'observe_pages'
  | 'snapshot'
  | 'tabs'
  | 'dialog'
  | 'history'
  | 'pointer';

// A synchronous dialog pauses the page. A snapshot or next form field must
// wait for an explicit decision, even if the input already has a receipt.
export function openedDialog(reply: Json) {
  return (
    reply !== null &&
    typeof reply === 'object' &&
    !Array.isArray(reply) &&
    reply.dialogOpened === true
  );
}

type Element = { ref: string; backendRef: string; role: string; name: string; incomplete?: true };
type Snapshot = {
  elements: Element[];
  snapshot: string;
  url: string;
  truncated?: boolean;
};
type PageObservation = ObservationTree & {
  fullPage?: boolean;
  waitUntil?: string;
  timeoutMs?: number;
  url: string;
  observe: 'snapshot' | 'screenshot' | 'both';
  expect?: { final_url?: string; visible_text?: string };
};
type Tab = {
  id: string;
  identity?: string;
  state?: string;
  observationRequired?: true;
  waitingForUser?: true;
  resumeAvailable?: true;
  taskBound?: true;
  lastUserAction?: string;
  url: string;
  title: string;
};
export type BrowserPageState = {
  prefix: string;
  next: number;
  active?: string;
  verification?: { page: string; reason: string };
  pendingChecks?: Map<string, string>;
  unreadCandidates?: Set<string>;
  expectedUrls?: Map<string, string>;
  checkAfterInput?: boolean;
  dialogPending?: boolean;
  stoppedReason?: string;
  elements: Map<string, Element>;
  tabIds: Map<string, string>;
  labels?: Map<string, string>;
  webMcpPending?: { page: string; navigation: number; handle: string };
};
function requireValue<T>(value: T | undefined, code: string): T {
  if (value === undefined) throw Error(code);
  return value;
}

export async function runPageOperation(input: {
  id: BrowserPageOperation;
  input: Json;
  state: BrowserPageState;
  call(method: string, args: Json): Promise<Json>;
}): Promise<BrowserCodeResult> {
  const { id, state, call } = input;
  const args = input.input as Record<string, Json>;
  const observations: Json[] = [];
  let observationIndex: number | undefined;
  const allocate = (prefix: string) => `${prefix}${state.prefix}-${++state.next}`;
  const tabs = async () => (await call('pages', {})) as unknown as Tab[];
  const tabId = (tab: Tab) => {
    const identity = tab.identity ?? tab.id;
    const known = state.tabIds.get(identity);
    if (known) return known;
    const fresh = allocate('t');
    state.tabIds.set(identity, fresh);
    return fresh;
  };
  const selected = () => requireValue(state.active, 'browser_page_selection_required');
  const action = (method: string, ...values: Json[]) =>
    call(method, { page: selected(), args: values });
  const capture = async () => {
    state.elements.clear();
    return (await action('snapshot')) as unknown as Snapshot;
  };
  const show = (snapshot: Snapshot): Json => {
    const ids = new Map<string, string>();
    const elements = snapshot.elements.map((element) => {
      const ref = allocate('e');
      ids.set(element.backendRef.replace(/^@/, ''), ref);
      // A ref identifies a node, but a clipped set does not prove the
      // uniqueness of a choice made from it. Keep that provenance on the alias.
      state.elements.set(ref, snapshot.truncated ? { ...element, incomplete: true } : element);
      return { ref, role: element.role, name: element.name };
    });
    return {
      ...snapshot,
      elements,
      snapshot: snapshot.snapshot.replace(/\bref=(e\d+)(?=[,\]])/g, (_, ref) =>
        ids.has(ref) ? `ref=${ids.get(ref)}` : `unavailable=${ref}`,
      ),
    };
  };
  const fresh = async () => show(await capture());
  const waitForLoad = async (loadState: Json | undefined, timeout: Json | undefined) => {
    if (!loadState) return;
    state.elements.clear();
    await action('waitFor', { kind: 'load', state: loadState }, timeout!);
  };
  const afterLoad = async () => {
    await waitForLoad(args.waitUntil, args.timeoutMs);
    return fresh();
  };
  const bind = async (tab: Tab, resume = false) => {
    if (tab.waitingForUser && (!resume || !tab.resumeAvailable))
      throw Error('browser_waiting_for_user');
    // A normally released page is selectable without a human handoff.
    // Rebind through the exact retained-page path, never by opening its URL.
    if (resume && !tab.waitingForUser && tab.state !== 'released')
      throw Error('browser_page_not_waiting');
    if (state.active && state.active !== tab.id) await action('switchAway');
    state.active = tab.id;
    if (resume && tab.waitingForUser) await action('resumePage');
    return fresh();
  };
  let result: Json;
  try {
    switch (id) {
      case 'tabs': {
        const listed = await tabs();
        if (args.action === 'new') {
          if (state.active) await action('switchAway');
          state.active = String(
            await call('open', { url: args.url!, newPage: args.webMCP === true ? 'webMCP' : true }),
          );
          result = await afterLoad();
        } else if (args.action === 'list') {
          result = {
            tabs: listed.map((tab) => ({
              tab_id: tabId(tab),
              state: tab.state ?? 'active',
              ...(tab.observationRequired ? { observation_required: true } : {}),
              ...(tab.waitingForUser ? { waitingForUser: true } : {}),
              ...(tab.resumeAvailable ? { resumeAvailable: true } : {}),
              ...(tab.taskBound ? { taskBound: true } : {}),
              ...(tab.lastUserAction ? { lastUserAction: tab.lastUserAction } : {}),
              url: tab.url,
              title: tab.title,
            })),
          };
        } else {
          const tab = requireValue(
            listed.find((candidate) => tabId(candidate) === args.tab_id),
            'browser_tab_stale',
          );
          if (args.action === 'select' || args.action === 'resume')
            result = await bind(tab, args.action === 'resume');
          else {
            if (tab.id !== state.active) throw Error('browser_tab_selection_required');
            result = await action('switchAway');
            delete state.active;
            state.elements.clear();
          }
        }
        break;
      }
      case 'navigate':
        if (state.active) await action('navigate', args.url!);
        else state.active = String(await call('open', { url: args.url! }));
        result = await afterLoad();
        break;
      case 'observe_pages': {
        const requested = args.items as PageObservation[];
        if (
          requested.filter(({ observe }) => observe !== 'snapshot').length > browserBatchImageLimit
        )
          throw Error('browser_observation_image_limit');
        const items = requested.map((item) => ({
          ...item,
          url: browserUrl(item.url),
          expectedUrl: item.expect?.final_url ? browserUrl(item.expect.final_url) : undefined,
        }));
        const metadata = scriptPageMetadata;
        const observationPage = async () =>
          (await action('observationPage')) as unknown as BrowserObservationPage;
        let previous: BrowserObservationPage | undefined;
        let stopped = false;
        for (const [i, item] of items.entries()) {
          const index = i + 1;
          observationIndex = index;
          if (stopped) {
            observations.push({ index, status: 'not_run' });
            continue;
          }
          if (
            previous &&
            previous.navigation === undefined &&
            !sameObservationPage(previous, await observationPage())
          ) {
            observations.push({ index, status: 'not_run', reason: 'observation_page_changed' });
            stopped = true;
            continue;
          }
          state.elements.clear();
          if (state.active) {
            const navigation = (await action(
              'navigate',
              item.url,
              ...(previous ? [{ ...previous }] : []),
            )) as { changedPage?: BrowserObservationPage | null };
            if ('changedPage' in navigation) {
              const changed = navigation.changedPage;
              observations.push({
                index,
                status: 'not_run',
                reason: 'observation_page_changed',
                ...(changed ? metadata(changed) : {}),
              });
              stopped = true;
              continue;
            }
          } else state.active = String(await call('open', { url: item.url }));
          await waitForLoad(item.waitUntil, item.timeoutMs);
          const before = await observationPage();
          const snapshot =
            item.observe !== 'screenshot' || item.expect ? await capture() : undefined;
          const after = snapshot ? await observationPage() : before;
          const samePage = sameObservationPage(before, after);
          const visibleText = item.expect?.visible_text;
          let reason = !samePage
            ? 'observation_page_changed'
            : item.expectedUrl && after.url !== item.expectedUrl
              ? 'unexpected_final_url'
              : undefined;
          const observed: Record<string, Json> = {
            index,
            ...metadata(after),
          };
          if (samePage && snapshot) {
            reason = scriptObservation(
              observed,
              items.length,
              snapshot,
              visibleText,
              item.observe === 'screenshot',
              reason,
              item,
            );
          }
          if (reason) {
            observations.push({ ...observed, status: 'stopped', reason });
            stopped = true;
            continue;
          }
          if (item.observe !== 'snapshot') {
            if (item.fullPage && after.navigation === undefined) throw Error('browser_image_stale');
            const image = (item.fullPage
              ? await action('pageImage', {
                  kind: 'full',
                  format: 'png',
                  navigation: after.navigation!,
                })
              : await action('screenshot', { ...after })) as unknown as
              | { imageRef: string }
              | { changedPage: BrowserObservationPage };
            const changedPage =
              'changedPage' in image
                ? image.changedPage
                : item.fullPage
                  ? await observationPage()
                  : undefined;
            if (
              'changedPage' in image ||
              (changedPage && !sameObservationPage(after, changedPage))
            ) {
              observations.push({
                index,
                ...metadata(changedPage!),
                status: 'stopped',
                reason: 'observation_page_changed',
              });
              stopped = true;
              continue;
            }
            observed.imageRef = image.imageRef;
          }
          observations.push({ ...observed, status: 'completed' });
          previous = after;
        }
        result = { status: stopped ? 'stopped' : 'completed', items: observations };
        break;
      }
      case 'snapshot':
        result = await afterLoad();
        break;
      case 'dialog':
        result =
          args.action === 'list'
            ? await action('dialogs')
            : await action(
                'dialog',
                args.target!,
                args.action!,
                ...(args.value === undefined ? [] : [args.value]),
              );
        break;
      case 'history':
        state.elements.clear();
        await action(String(args.action));
        result = await afterLoad();
        break;
      case 'pointer': {
        state.elements.clear();
        const receipt = await action('pointer', {
          imageRef: args.image_ref!,
          kind: args.action!,
          from: args.from!,
          ...(args.to ? { to: args.to } : {}),
          ...(args.steps !== undefined ? { steps: args.steps, durationMs: args.durationMs! } : {}),
        });
        result = openedDialog(receipt) ? { dialogOpened: true } : await fresh();
        break;
      }
      default:
        throw Error('browser_api_unavailable');
    }
    return { value: result, output: '' };
  } catch (error) {
    const message =
      error instanceof Error && /^browser_[a-z_]+$/.test(error.message)
        ? error.message
        : 'browser_operation_failed';
    return {
      value: null,
      output:
        observationIndex !== undefined
          ? JSON.stringify({
              items: observations,
              interrupted_at: observationIndex,
              not_run: (args.items as PageObservation[])
                .map((_, i) => i + 1)
                .slice(observationIndex),
            })
          : '',
      failure: { kind: 'api', message },
    };
  }
}
