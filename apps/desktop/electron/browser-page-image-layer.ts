// A layer may have the right dimensions while Chromium has culled the entire
// tail. Require paint evidence for every text line and solid block, including
// a distinct item near the bottom. Do not send DOM text to the browser host.
export type PaintEvidence = {
  rects: [number, number, number, number, string][];
  lines: [number, number, number][];
};

export const inspectPaint = String.raw`(all,width,height)=>{
  if(document.compatMode!=='CSS1Compat'||document.fonts.status!=='loaded'||visualViewport?.scale!==1||
    document.getSelection()?.isCollapsed===false||document.activeElement!==document.body)return null;
  const rects=[],lines=[];
  let tail=false,characters=0;
  for(const el of all){
    const style=getComputedStyle(el);
    if(style.display==='none'||style.visibility!=='visible')continue;
    const b=el.getBoundingClientRect();
    // The idle native cursor has no paint. Do not trust an ID or skip
    // populated shadow trees, which the outer observer always rejects.
    if(el.shadowRoot&&!el.shadowRoot.childNodes.length&&!el.childNodes.length&&
       b.width===0&&b.height===0&&style.pointerEvents==='none'&&
       ['::before','::after'].every(p=>['none','normal'].includes(getComputedStyle(el,p).content)))continue;
    if(el.matches('img,picture,svg,math,audio,input,textarea,select,button,dialog,details,progress,meter,marquee,li')||
      style.display==='contents'||style.borderImageSource!=='none'||style.outlineStyle!=='none'||
      ['Top','Right','Bottom','Left'].some(side=>style['border'+side+'Width']!=='0px')||
      style.contentVisibility!=='visible'||style.transform!=='none'||style.translate!=='none'||
      style.rotate!=='none'||style.scale!=='none'||style.filter!=='none'||style.opacity!=='1'||
      style.backgroundImage!=='none'||style.boxShadow!=='none'||style.textShadow!=='none'||
      style.clipPath!=='none'||style.maskImage!=='none'||style.position==='fixed'||style.position==='sticky'||
      style.webkitTextSecurity!=='none'||['::before','::after'].some(p=>!['none','normal'].includes(getComputedStyle(el,p).content)))return null;
    if(!el.getClientRects().length)continue;
    if(style.backgroundColor!=='rgba(0, 0, 0, 0)'&&b.width&&b.height){
      const m=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(style.backgroundColor);
      if(!m||![b.left,b.top,b.right,b.bottom].every(Number.isFinite))return null;
      const color='#FF'+m.slice(1).map(v=>Number(v).toString(16).padStart(2,'0')).join('').toUpperCase();
      rects.push([b.left,b.top,b.right,b.bottom,color]);
      if(b.top>=height-160&&b.bottom===height)tail=true;
    }
    for(const node of el.childNodes){
      if(node.nodeType!==Node.TEXT_NODE)continue;
      characters+=node.length;
      if(characters>262144)return null;
      if(!node.textContent.trim())continue;
      const range=document.createRange();
      range.selectNodeContents(node);
      for(const line of range.getClientRects()){
        if(!line.width||!line.height)continue;
        if(line.left<0||line.right>width||line.top<0||line.bottom>height)return null;
        lines.push([line.left,line.top,line.bottom]);
        if(line.top>=height-160)tail=true;
        if(lines.length>2048)return null;
      }
    }
    if(rects.length>1024)return null;
  }
  return tail?{rects,lines}:null;
}`;

type Layer = {
  layerId: string;
  backendNodeId?: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  drawsContent: boolean;
  transform?: number[];
  parentLayerId?: string;
  invisible?: boolean;
};
type Paint = {
  method: string;
  params: {
    rect?: { left: number; top: number; right: number; bottom: number };
    paint?: { color: string };
    x?: number;
    y?: number;
  };
};
function blocked(): never {
  throw Error('browser_page_image_blocked');
}
function verifyPaint(commands: Paint[], expected: PaintEvidence, dpr: number) {
  if (!Array.isArray(commands) || commands.length > 8192) blocked();
  const rects = new Set<string>();
  const text: Paint['params'][] = [];
  for (const { method, params } of commands) {
    if (method === 'drawRect' && params.rect) {
      const { left, top, right, bottom } = params.rect;
      rects.add(JSON.stringify([left, top, right, bottom, params.paint?.color?.toUpperCase()]));
    } else if (method === 'drawTextBlob') text.push(params);
    else if (method !== 'drawPaint') blocked();
  }
  for (const [left, top, right, bottom, color] of expected.rects) {
    const box = [left, top, right, bottom].map((v) => Math.round(v * dpr));
    if (!rects.has(JSON.stringify([...box, color]))) blocked();
  }
  for (const [left, top, bottom] of expected.lines) {
    const i = text.findIndex(
      ({ x, y }) =>
        typeof x === 'number' &&
        typeof y === 'number' &&
        Math.abs(x - left * dpr) <= 1 &&
        y >= top * dpr &&
        y <= bottom * dpr,
    );
    if (i < 0) blocked();
    text.splice(i, 1);
  }
  if (text.length) blocked();
}

export async function captureDocumentLayer(
  port: Electron.Debugger,
  metrics: {
    width: number;
    height: number;
    dpr: number;
    paint: PaintEvidence;
    viewport: [number, number];
  },
  viewport: () => Promise<string>,
  check: () => void,
): Promise<string> {
  const { width, height, paint, dpr, viewport: frameSize } = metrics;
  const pixelWidth = Math.round(width * dpr),
    pixelHeight = Math.round(height * dpr);
  if (
    !Number.isFinite(dpr) ||
    dpr < 1 ||
    pixelWidth > 1920 ||
    pixelHeight > 8192 ||
    pixelWidth * pixelHeight > 8388608
  )
    blocked();
  let layers: Layer[] | undefined;
  const changed = (
    _event: unknown,
    method: string,
    params: { layers?: Layer[] },
    session?: string,
  ) => {
    if (!session && method === 'LayerTree.layerTreeDidChange') layers = params.layers;
  };
  const send = async (method: string, params: Record<string, unknown> = {}) => {
    check();
    return port.sendCommand(method, params);
  };
  const doc = async () => {
    const id = (await send('DOM.getDocument', { depth: 0 })).root?.backendNodeId;
    if (!Number.isSafeInteger(id) || id <= 0) blocked();
    return id;
  };
  const owner = await doc();
  // A hidden native widget can publish its layer tree but never produce
  // a compositor frame. Do not leave the lease waiting for it indefinitely.
  const until = performance.now() + 10000;
  const frame = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        viewport(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error('browser_page_image_blocked')),
            Math.max(0, until - performance.now()),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const current = () => {
    const painted = layers?.filter((l) => l.drawsContent && l.width > 0 && l.height > 0);
    const layer = painted?.find((l) => l.backendNodeId === owner);
    if (
      !layer ||
      !painted ||
      painted.length > 2 ||
      layer.backendNodeId !== owner ||
      layer.transform ||
      layer.invisible ||
      layer.offsetX !== 0 ||
      layer.offsetY !== 0 ||
      Math.round(layer.width / dpr) !== width ||
      layer.width > 1920 ||
      layer.width * layer.height > 8388608 ||
      layer.height !== pixelHeight ||
      !layer.layerId
    )
      blocked();
    // Windows paints its vertical scrollbar as a separate sibling. Only
    // discard that exact outside strip, never an overlay within the document.
    for (const sibling of painted) {
      if (sibling === layer) continue;
      const translation = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, layer.width, 0, 0, 1];
      if (
        sibling.backendNodeId !== undefined ||
        sibling.parentLayerId !== layer.parentLayerId ||
        sibling.offsetX !== 0 ||
        sibling.offsetY !== 0 ||
        sibling.width > 32 * dpr ||
        Math.round((layer.width + sibling.width) / dpr) !== frameSize[0] ||
        Math.round(sibling.height / dpr) !== frameSize[1] ||
        JSON.stringify(sibling.transform) !== JSON.stringify(translation)
      )
        blocked();
    }
    return layer;
  };
  const read = async ({ layerId, width: deviceWidth }: Layer) => {
    const { snapshotId } = await send('LayerTree.makeSnapshot', { layerId });
    if (!snapshotId) blocked();
    try {
      verifyPaint(
        (await send('LayerTree.snapshotCommandLog', { snapshotId })).commandLog,
        paint,
        dpr,
      );
      const { dataURL } = await send('LayerTree.replaySnapshot', { snapshotId, scale: 1 / dpr });
      const prefix = 'data:image/png;base64,';
      if (
        typeof dataURL !== 'string' ||
        !dataURL.startsWith(prefix) ||
        dataURL.length > prefix.length + 4 * Math.ceil(4194304 / 3)
      )
        blocked();
      const header = Buffer.from(dataURL.slice(prefix.length, prefix.length + 32), 'base64');
      if (
        header.length < 24 ||
        header.readUInt32BE(16) !== Math.ceil(deviceWidth / dpr) ||
        header.readUInt32BE(20) !== height
      )
        blocked();
      const raw = dataURL.slice(prefix.length);
      if (Buffer.byteLength(raw, 'base64') > 4194304) blocked();
      return raw;
    } finally {
      await port.sendCommand('LayerTree.releaseSnapshot', { snapshotId });
    }
  };
  port.on('message', changed);
  try {
    await send('LayerTree.enable');
    // Request a normal frame so a settled page publishes its current tree.
    const first = await frame();
    if (
      !layers?.some((l) => l.drawsContent && l.backendNodeId === owner) &&
      (await frame()) !== first
    )
      blocked();
    const layer = current();
    const raw = await read(layer);
    if (
      first !== (await frame()) ||
      layer.layerId !== current().layerId ||
      layer.width !== current().width ||
      raw !== (await read(layer)) ||
      layer.layerId !== current().layerId ||
      layer.width !== current().width ||
      owner !== (await doc())
    )
      throw Error('browser_page_read_stale');
    return raw;
  } finally {
    port.off('message', changed);
    await port.sendCommand('LayerTree.disable');
  }
}
