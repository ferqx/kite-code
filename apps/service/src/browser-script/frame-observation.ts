import { randomUUID } from 'node:crypto';
import { verificationPrompt } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import { AccessibleDocument, type DocumentState, type PageNode } from './accessibility';
import { auditOptions, auditView, headingLevels } from './accessibility-audit';
import { frameAction, validateFrameAction } from './frame-actions';
import { denied } from './inputs';
import type { OwnedDocumentPort } from './page-driver';

type Frame = {
  id: string;
  parentId?: string;
  loaderId: string;
  name?: string;
  url: string;
  urlFragment?: string;
  securityOrigin: string;
};
type Tree = { frame: Frame; childFrames?: Tree[] };
type Query = { key: 'name' | 'url' | 'id'; value: string };
type Binding = { path: Query[]; identity: string; nodes: PageNode[]; parentToken?: string };

function address(frame: Frame) {
  return frame.url + (frame.urlFragment ?? '');
}
function origin(frame: Frame) {
  if (
    !frame.id ||
    !frame.loaderId ||
    typeof frame.id !== 'string' ||
    typeof frame.loaderId !== 'string' ||
    typeof frame.url !== 'string' ||
    address(frame).length > 8192
  )
    denied('browser_frame_unavailable');
  let url: URL;
  try {
    url = new URL(address(frame));
  } catch {
    denied('browser_frame_unavailable');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    frame.securityOrigin !== url.origin
  )
    denied('browser_frame_unavailable');
  return url.origin;
}

function resolve(tree: Tree, source: DocumentState, path: Query[], parent?: Binding) {
  const main = tree?.frame;
  if (!main || main.parentId !== undefined || address(main) !== source.url)
    denied('browser_page_observation_changed');
  const parentOrigin = origin(main);
  const ancestors = [main];
  let current = tree;
  const identity = () =>
    JSON.stringify([
      source.navigation,
      ...ancestors.map((f) => [f.id, f.loaderId, address(f), f.name]),
    ]);
  for (const [index, query] of path.entries()) {
    if (parent && index === path.length - 1 && identity() !== parent.identity)
      denied('browser_page_observation_changed');
    const children = current.childFrames ?? [];
    if (
      !Array.isArray(children) ||
      children.some((child) => !child?.frame || child.frame.parentId !== current.frame.id)
    )
      denied('browser_frame_unavailable');
    const matches = children.filter(
      ({ frame }) => (query.key === 'url' ? address(frame) : frame[query.key]) === query.value,
    );
    if (!matches.length) denied('browser_locator_not_found');
    if (matches.length !== 1) denied('browser_locator_ambiguous');
    const child = matches[0]!.frame;
    if (
      ancestors.some((frame) => frame.id === child.id) ||
      origin(child) !== parentOrigin ||
      children.filter((item) => item.frame.id === child.id).length !== 1
    )
      denied('browser_frame_unavailable');
    current = matches[0]!;
    ancestors.push(child);
  }
  return {
    main,
    child: current.frame,
    subtree: current,
    ancestors: ancestors.slice(0, -1),
    identity: identity(),
  };
}

function observe(raw: unknown, frame: Frame, source: DocumentState) {
  const nodes = (
    raw as {
      nodes?: { frameId?: string; role?: { value?: unknown }; name?: { value?: unknown } }[];
    }
  )?.nodes;
  const roots = Array.isArray(nodes) ? nodes.filter((n) => n?.role?.value === 'RootWebArea') : [];
  if (roots.length !== 1 || roots[0]?.frameId !== frame.id)
    denied('browser_page_observation_changed');
  const label = roots[0].name?.value;
  const title = typeof label === 'string' ? label : '';
  const document = new AccessibleDocument();
  const view = document.observe(raw, { ...source, url: address(frame), title });
  const truncated =
    !!view.truncated ||
    view.snapshot.length > 65536 ||
    Object.keys(view.refs).length > 200 ||
    title.length > 1024;
  return {
    projection: view,
    nodes: Object.keys(view.refs).map((ref) => document.readTarget(`@${ref}`, source.navigation)),
    title: title.slice(0, 1024),
    snapshot: view.snapshot.replace(/ \[ref=e\d+\]/g, '').slice(0, 65536),
    truncated,
    userAction: verificationPrompt(view.snapshot, title),
  };
}

export function createFrameReader(port: OwnedDocumentPort) {
  const bindings = new Map<string, Binding>();
  const edits = new Map<string, Json>();
  // Discovery never reads a child's contents. A reference can only request
  // the first checked observation, never authorize an element operation.
  const candidates = new Map<string, Omit<Binding, 'nodes'>>();
  function discover(tree: Tree, source: DocumentState, parentToken?: string) {
    const parent = parentToken ? bindings.get(parentToken) : undefined;
    const frames: { ref: string }[] = [];
    if ((parentToken && !parent) || (parent?.path.length ?? 0) >= 8) return frames;
    const subtree = parent ? resolve(tree, source, parent.path).subtree : tree;
    if (!Array.isArray(subtree?.childFrames) || subtree.childFrames.length > 128) return frames;
    for (const item of subtree.childFrames) {
      if (frames.length >= 16) break;
      const child = item?.frame;
      if (
        !child?.id ||
        /[?#]|(?:token|credential|password|secret|session|auth|login|payment)|[a-zA-Z0-9_-]{24,}/i.test(
          address(child),
        )
      )
        continue;
      const path: Query[] = [...(parent?.path ?? []), { key: 'id', value: child.id }];
      let identity: string;
      try {
        identity = resolve(tree, source, path, parent).identity;
      } catch {
        continue;
      }
      let ref = [...candidates].find(
        ([, entry]) => entry.identity === identity && entry.parentToken === parentToken,
      )?.[0];
      if (!ref) {
        ref = 'frame-' + randomUUID();
        if (candidates.size >= 128) candidates.delete(candidates.keys().next().value!);
        candidates.set(ref, { path, identity, ...(parentToken ? { parentToken } : {}) });
      }
      frames.push({ ref });
    }
    return frames;
  }
  const getBinding = (token: string) => {
    const binding = bindings.get(token);
    let entry = binding;
    while (entry?.parentToken) {
      entry = bindings.get(entry.parentToken);
      if (!entry) return undefined;
    }
    return binding;
  };
  const inspect = async (target: Json, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (!target || typeof target !== 'object' || Array.isArray(target))
      denied('browser_control_arguments_invalid');
    const keys = Object.keys(target).filter((k) => k !== 'parentToken');
    if (keys.length !== 1) denied('browser_control_arguments_invalid');
    const key = keys[0]!;
    const candidate =
      key === 'token' && typeof target.token === 'string'
        ? candidates.get(target.token)
        : undefined;
    if (candidate && candidate.parentToken !== target.parentToken)
      denied('browser_frame_unavailable');
    const parentToken = candidate?.parentToken ?? target.parentToken;
    if (
      parentToken !== undefined &&
      ((key === 'token' && !candidate) ||
        typeof parentToken !== 'string' ||
        !parentToken ||
        parentToken.length > 64)
    )
      denied('browser_control_arguments_invalid');
    const value = target[key];
    if (
      (key !== 'name' && key !== 'url' && key !== 'token') ||
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > (key === 'url' ? 8192 : key === 'name' ? 1000 : 64)
    )
      denied('browser_control_arguments_invalid');
    const existing = key === 'token' ? getBinding(value) : undefined;
    const parent = typeof parentToken === 'string' ? getBinding(parentToken) : undefined;
    if (parentToken !== undefined && !parent) denied('browser_frame_unavailable');
    const path: Query[] | undefined =
      key === 'token'
        ? (candidate?.path ?? existing?.path)
        : [...(parent?.path ?? []), { key, value }];
    if (!path || path.length > 8) denied('browser_frame_unavailable');
    const source = await port.read(signal);
    const send = (method: string, params: Record<string, unknown>) => {
      signal.throwIfAborted();
      return port.send(method, params, signal, source.navigation);
    };
    const locate = async () => {
      const raw = (await send('Page.getFrameTree', {})) as { frameTree: Tree };
      if (
        (key === 'token' && getBinding(value) !== existing) ||
        (typeof parentToken === 'string' && getBinding(parentToken) !== parent)
      )
        denied('browser_frame_unavailable');
      const binding = resolve(raw.frameTree, source, path, parent);
      if (
        candidate &&
        (candidates.get(value) !== candidate || binding.identity !== candidate.identity)
      )
        denied('browser_page_observation_changed');
      if (existing && existing.identity !== binding.identity)
        denied('browser_page_observation_changed');
      return { ...binding, tree: raw.frameTree };
    };
    const before = await locate();
    const checkAncestors = async () => {
      for (const ancestor of before.ancestors) {
        const raw = await send(
          'Accessibility.getFullAXTree',
          ancestor === before.main ? {} : { frameId: ancestor.id },
        );
        const current = await port.read(signal);
        signal.throwIfAborted();
        if (current.navigation !== source.navigation || current.url !== source.url)
          denied('browser_page_observation_changed');
        const view = observe(raw, ancestor, current);
        if (
          view.userAction ||
          (ancestor === before.main && verificationPrompt(view.snapshot, current.title))
        )
          denied('browser_user_action_required');
        if (view.truncated) denied('browser_locator_incomplete');
      }
    };
    await checkAncestors();
    const tree = await send('Accessibility.getFullAXTree', { frameId: before.child.id });
    const view = observe(tree, before.child, source);
    await checkAncestors();
    const after = await locate();
    const final = await port.read(signal);
    signal.throwIfAborted();
    if (
      before.identity !== after.identity ||
      final.navigation !== source.navigation ||
      final.url !== source.url
    )
      denied('browser_page_observation_changed');
    const token = existing ? value : randomUUID();
    if (!existing) {
      if (bindings.size >= 32) {
        const keep = new Set<string>();
        let entry = typeof parentToken === 'string' ? parentToken : undefined;
        while (entry) {
          keep.add(entry);
          entry = bindings.get(entry)?.parentToken;
        }
        const oldest = [...bindings.keys()].find((key) => !keep.has(key));
        if (!oldest) denied('browser_frame_unavailable');
        bindings.delete(oldest);
      }
      bindings.set(token, {
        path,
        ...(typeof parentToken === 'string' ? { parentToken } : {}),
        identity: before.identity,
        nodes: view.truncated ? [] : view.nodes,
      });
    }
    return { token, view, before, send, source, existing, locate, tree, frameTree: after.tree };
  };
  const read = async (target: Json, signal: AbortSignal): Promise<Json> => {
    const { token, view, before, source, frameTree } = await inspect(target, signal);
    const frames = view.userAction || view.truncated ? [] : discover(frameTree, source, token);
    return {
      token,
      depth: before.ancestors.length,
      ...(frames.length ? { frames } : {}),
      url: address(before.child),
      title: view.title,
      snapshot: view.snapshot,
      truncated: view.truncated,
      ...(view.userAction ? { userAction: view.userAction } : {}),
    };
  };
  const action = async (
    token: string,
    locator: Json,
    command: Json,
    signal: AbortSignal,
  ): Promise<Json> => {
    const request = validateFrameAction(locator, command);
    const { view, before, send, existing, locate, source } = await inspect({ token }, signal);
    if (!existing || getBinding(token) !== existing) denied('browser_frame_unavailable');
    if (view.userAction) denied('browser_user_action_required');
    if (view.truncated) denied('browser_locator_incomplete');
    const verify = async () => {
      const binding = await locate();
      const current = await port.read(signal);
      signal.throwIfAborted();
      if (
        getBinding(token) !== existing ||
        current.navigation !== source.navigation ||
        current.url !== source.url
      )
        denied('browser_page_observation_changed');
      return binding.child;
    };
    return frameAction(
      request,
      existing.nodes,
      view.nodes,
      send,
      address(before.child),
      before.ancestors.map(address).reverse(),
      verify,
      { edits, identity: before.identity },
    );
  };
  const audit = async (token: string, options: Json, signal: AbortSignal) => {
    const selected = auditOptions(options);
    const { view, tree } = await inspect({ token }, signal);
    if (view.userAction) denied('browser_user_action_required');
    return auditView(
      { ...view.projection, truncated: view.truncated },
      selected,
      selected.rules.includes('heading_order') ? headingLevels(tree) : [],
    );
  };
  return Object.assign(read, {
    action,
    audit,
    async discover(source: DocumentState, signal: AbortSignal) {
      const raw = (await port.send('Page.getFrameTree', {}, signal, source.navigation)) as {
        frameTree: Tree;
      };
      signal.throwIfAborted();
      return discover(raw.frameTree, source);
    },
    clear: () => {
      bindings.clear();
      candidates.clear();
      edits.clear();
    },
  });
}
