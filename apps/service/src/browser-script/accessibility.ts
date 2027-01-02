import { BrowserTransportError } from '@kite-ai/agent/browser';

type AXValue = { value?: unknown };
type Node = {
  nodeId: string;
  backendDOMNodeId?: number;
  ignored?: boolean;
  role?: AXValue;
  name?: AXValue;
  value?: AXValue;
  properties?: { name: string; value?: AXValue }[];
  childIds?: string[];
};

export type DocumentState = { navigation: number; url: string; title: string; popupBlocked?: true };
export type PageNode = {
  backendNodeId: number;
  navigation: number;
  role: string;
  name: string;
  disabled: boolean;
  checked?: boolean;
  // Private AX ancestry, never a public reference or a script-supplied id.
  optionOwner?: { backendNodeId: number; multiple: boolean; disabled: boolean };
};

const textControls = new Set(['textbox', 'searchbox', 'spinbutton', 'textfieldwithcombobox']);

const interactive = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'listbox',
  'option',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'treeitem',
  'slider',
  'spinbutton',
  'togglebutton',
  'disclosuretriangle',
]);

const text = (value?: AXValue) =>
  typeof value?.value === 'string' ? value.value.replace(/[\r\n\t]+/g, ' ').trim() : '';

/** Per attached page. Keep a reference only while the exact backend node survives.
 * A replacement with the same role and name must never inherit the previous id. */
export class AccessibleDocument {
  private next = 0;
  private textNodes: string[] = [];

  hasText(value: string) {
    return this.textNodes.some((text) => text.includes(value));
  }
  private nodes = new Map<string, PageNode>();
  private byBackend = new Map<number, string>();

  target(selector: unknown, navigation: number) {
    const node = this.readTarget(selector, navigation);
    if (!interactive.has(node.role))
      throw new BrowserTransportError('browser_element_not_interactive', false);
    if (node.disabled) throw new BrowserTransportError('browser_element_disabled', false);
    return node;
  }

  readTarget(selector: unknown, navigation: number) {
    const ref =
      typeof selector === 'string' && /^@e[1-9]\d*$/.test(selector) ? selector.slice(1) : '';
    const node = this.nodes.get(ref);
    if (!node || node.navigation !== navigation)
      throw new BrowserTransportError('browser_stale_element', false);
    return node;
  }

  observedRef(backendNodeId: number, navigation: number) {
    const ref = this.byBackend.get(backendNodeId);
    return ref && this.nodes.get(ref)?.navigation === navigation ? ref : undefined;
  }

  clear() {
    this.textNodes = [];
    this.byBackend.clear();
    this.nodes.clear();
  }

  observe(value: unknown, document: DocumentState) {
    const raw = (value as { nodes?: Node[] } | null)?.nodes;
    if (!Array.isArray(raw) || !raw.length || !raw.every((n) => typeof n?.nodeId === 'string'))
      throw new BrowserTransportError('browser_snapshot_invalid', false);
    const tree = new Map(raw.map((node) => [node.nodeId, node]));
    if (tree.size !== raw.length)
      throw new BrowserTransportError('browser_snapshot_invalid', false);
    const seen = new Set<string>();
    const records = new Map<string, PageNode>();
    const byBackend = new Map<number, string>();
    const refs: Record<string, { role: string; name: string }> = {};
    const lines: string[] = [];
    const textNodes: string[] = [];
    // AX responses need not be in reading order. Walk childIds, including
    // ignored structural nodes, without recursing down untrusted page depth.
    const root = raw.find((n) => text(n.role).toLowerCase() === 'rootwebarea') ?? raw[0]!;
    const stack: { node: Node; depth: number; owner?: PageNode['optionOwner'] }[] = [
      { node: root, depth: 0 },
    ];
    let length = 0;
    let incomplete = false;
    let refsClipped = false;
    while (stack.length) {
      const { node, depth, owner } = stack.pop()!;
      if (seen.has(node.nodeId)) {
        incomplete = true;
        continue;
      }
      seen.add(node.nodeId);
      const rawRole = text(node.role).toLowerCase();
      const editor =
        rawRole === 'generic' &&
        node.properties?.some(
          (p) =>
            p.name === 'editable' &&
            (p.value?.value === 'richtext' || p.value?.value === 'plaintext'),
        );
      // Chromium can expose a contenteditable root as a generic AX node.
      // Treat its children as private text even when no explicit role is set.
      const role = editor ? 'textbox' : rawRole;
      const optionOwner = role === 'option' ? owner : undefined;
      let childOwner = role === 'combobox' || role === 'listbox' ? undefined : owner;
      const name = editor && text(node.name) === text(node.value) ? '' : text(node.name);
      const visible = !node.ignored && role && !['none', 'generic', 'inlinetextbox'].includes(role);
      if (visible) {
        if (role === 'statictext' && name) textNodes.push(name);
        const property = (key: string) =>
          node.properties?.find((p) => p.name === key)?.value?.value;
        const disabled = property('disabled') === true;
        const expanded = property('expanded');
        const marked = property('checked');
        const checked =
          marked === undefined || marked === 'mixed'
            ? undefined
            : marked === true || marked === 'true';
        const backendNodeId = node.backendDOMNodeId;
        let ref: string | undefined;
        // The public element label is bounded at 1000 UTF-16 units. Its
        // prefix must never become an exact match for the longer name.
        const addressable = interactive.has(role) || role === 'image' || role === 'img';
        if (addressable && records.size >= 200) refsClipped = true;
        else if (addressable && name.length > 1000) incomplete = true;
        else if (
          addressable &&
          backendNodeId &&
          Number.isSafeInteger(backendNodeId) &&
          backendNodeId > 0 &&
          !byBackend.has(backendNodeId)
        ) {
          const oldRef = this.byBackend.get(backendNodeId);
          const old = oldRef && this.nodes.get(oldRef);
          if (role === 'combobox' || role === 'listbox')
            childOwner = {
              backendNodeId,
              disabled,
              multiple: property('multiselectable') === true,
            };
          ref =
            old &&
            old.navigation === document.navigation &&
            old.role === role &&
            old.name === name &&
            old.optionOwner?.backendNodeId === optionOwner?.backendNodeId &&
            old.optionOwner?.multiple === optionOwner?.multiple
              ? oldRef
              : `e${++this.next}`;
          byBackend.set(backendNodeId, ref);
          records.set(ref, {
            backendNodeId,
            navigation: document.navigation,
            role,
            name,
            disabled,
            checked,
            ...(optionOwner ? { optionOwner } : {}),
          });
          refs[ref] = { role, name };
        }
        let line = `${'  '.repeat(Math.min(depth, 48))}- ${role}`;
        // Keep in-page strings such as "[ref=e1]" separate from real ref markers.
        if (name) line += ` ${JSON.stringify(name).replaceAll('ref=', '\\u0072ef=')}`;
        if (disabled) line += ' [disabled]';
        if (typeof expanded === 'boolean') line += expanded ? ' [expanded]' : ' [collapsed]';
        if (marked === 'mixed') line += ' [mixed]';
        if (checked !== undefined) line += checked ? ' [checked]' : ' [unchecked]';
        if (ref) line += ` [ref=${ref}]`;
        // AX exposes protected fields using platform-specific masked values.
        // Do not project form contents into the text observation.
        lines.push(line);
        length += line.length + 1;
        // Exhausting the reference budget does not exhaust the text budget.
        if (length > 65537) {
          incomplete = true;
          break;
        }
      }
      // Chromium may repeat an input value as StaticText below an ignored
      // inner editor. Keep the labelled field itself, but never collect its
      // contents as document text, wait matches or actionable descendants.
      if (
        textControls.has(role) ||
        node.properties?.some((p) => p.name === 'editable' && !!p.value?.value)
      )
        continue;
      for (let i = (node.childIds?.length ?? 0) - 1; i >= 0; i--) {
        const child = tree.get(node.childIds![i]!);
        if (child) stack.push({ node: child, depth: depth + (visible ? 1 : 0), owner: childOwner });
        else incomplete = true;
      }
    }
    this.textNodes = textNodes;
    this.nodes = records;
    this.byBackend = byBackend;
    return {
      origin: document.url,
      title: document.title,
      ...(document.popupBlocked ? { popupBlocked: true } : {}),
      snapshot: lines.join('\n'),
      refs,
      ...(incomplete || refsClipped ? { truncated: true } : {}),
      ...(refsClipped && !incomplete ? { textComplete: true } : {}),
    };
  }
}
