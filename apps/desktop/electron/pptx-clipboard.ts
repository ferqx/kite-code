const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export type ShapeTemplate = { xml: string; links: string[] };

// Keep the native XML as the base for the same text-run and format patches the
// original uses. Slide-local relationship IDs cannot be reused on another page.
export function captureTemplate(node: Element, relations: Document | undefined): ShapeTemplate {
  const clone = node.cloneNode(true) as Element;
  // Detached subtrees must retain inherited prefixes (including r:embed and
  // namespace names referenced by markup-compatibility attributes).
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    for (const attr of parent.attributes) {
      if (attr.namespaceURI === 'http://www.w3.org/2000/xmlns/' && !clone.hasAttribute(attr.name))
        clone.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
  }
  const serializer = new XMLSerializer();
  const mapped = new Map<string, string>();
  const links: string[] = [];
  for (const el of [clone, ...clone.getElementsByTagName('*')]) {
    for (const attr of el.attributes) {
      if (attr.namespaceURI !== r || !attr.value) continue;
      const old = attr.value;
      let id = mapped.get(old);
      if (!id) {
        const link =
          relations &&
          Array.from(relations.documentElement.children).find(
            (v) => v.localName === 'Relationship' && v.getAttribute('Id') === old,
          );
        if (!link) throw Error('pptx_missing_link');
        const copy = link.cloneNode(true) as Element;
        id = 'kite' + crypto.randomUUID().replaceAll('-', '');
        copy.setAttribute('Id', id);
        mapped.set(old, id);
        links.push(serializer.serializeToString(copy));
      }
      attr.value = id;
    }
  }
  return { xml: serializer.serializeToString(clone), links };
}

export function insertTemplate(doc: Document, source: Element, id: string, allocate: () => number) {
  const tree = doc.getElementsByTagNameNS(p, 'spTree')[0]!;
  const clone = doc.importNode(source, true);
  const ids = Array.from(clone.getElementsByTagNameNS(p, 'cNvPr'));
  if (!ids.length) throw Error('pptx_invalid_template');
  for (const [i, el] of ids.entries()) el.setAttribute('id', i ? String(allocate()) : id);
  for (const el of Array.from(clone.getElementsByTagNameNS('*', 'creationId'))) {
    if (el.hasAttribute('id')) el.setAttribute('id', '{' + crypto.randomUUID().toUpperCase() + '}');
  }
  tree.insertBefore(
    clone,
    Array.from(tree.children).find((el) => el.localName === 'extLst') ?? null,
  );
}
