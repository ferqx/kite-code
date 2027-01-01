import { randomUUID } from 'node:crypto';
import { captureDocumentLayer, inspectPaint, type PaintEvidence } from './browser-page-image-layer';

type Options = {
  kind: 'full' | 'annotated' | 'viewport';
  format: 'png' | 'jpeg';
  quality?: number;
};
type Box = { index: number; x: number; y: number; width: number; height: number; role: string };
type Image = {
  data: string;
  width: number;
  height: number;
  mediaType: 'image/png' | 'image/jpeg';
  annotations?: Box[];
};
export type PageImagePort = (options: Options, current: () => boolean) => Promise<Image>;

export function pageImageOptions(input: Record<string, unknown>): Options | undefined {
  const { kind, format = 'png', quality } = input;
  if (
    (kind !== 'full' && kind !== 'annotated' && kind !== 'viewport') ||
    (format !== 'png' && format !== 'jpeg')
  )
    return;
  if (quality === undefined) return { kind, format };
  if (
    format !== 'jpeg' ||
    typeof quality !== 'number' ||
    !Number.isInteger(quality) ||
    quality < 1 ||
    quality > 100
  )
    return;
  return { kind, format, quality };
}

// Only return ordinary role names and boxes. No labels, values, URLs or
// control identifiers leave this isolated world. Reject uninspectable surfaces.
const observe = `((key,full)=>{
 let changed=false;
 const observer=new MutationObserver(()=>{changed=true});
 const change=()=>{changed=true};
 const events=['scroll','resize','input','change','focusin','focusout','focus','blur'];
 function end(){
   observer.disconnect();
   for(const event of events)removeEventListener(event,change,true);
   delete globalThis[key];
   clearTimeout(timer);
 }
 const timer=setTimeout(end,15000);
 function inspect(){
   const width=innerWidth,height=innerHeight,dpr=devicePixelRatio;
   const root=document.scrollingElement;
   if(!root||document.readyState!=='complete'||document.getAnimations().some(a=>a.playState==='running')||
      width<1||height<1||width>1920||height>1080||dpr<=0||width*height*dpr*dpr>8388608||
      (full&&(scrollX!==0||scrollY!==0||root.scrollWidth>root.clientWidth||root.scrollWidth>width)))return null;
   const tall=full&&root.scrollHeight>root.clientHeight;
   if(tall&&(dpr<1||root.scrollHeight>8192||root.clientWidth*root.scrollHeight*dpr*dpr>8388608))return null;
   const all=document.getElementsByTagName('*');
   if(all.length>20000)return null;
   const boxes=[];
   for(const el of all){
     // The native pointer leaves an empty open shadow root while idle.
     // Watch that root too, and never accept hidden contents by host ID.
     if(el.shadowRoot){
       if(el.shadowRoot.childNodes.length)return null;
       observer.observe(el.shadowRoot,{subtree:true,childList:true,attributes:true,characterData:true});
     }
     if(el.localName.includes('-')||
       el.matches('iframe,frame,embed,object,canvas,video,[contenteditable],input[type=password i],input[type=file i],[autocomplete~=one-time-code i],[autocomplete~=current-password i],[autocomplete~=new-password i],[autocomplete~=webauthn i]'))return null;
     if(el instanceof HTMLImageElement&&el.currentSrc&&new URL(el.currentSrc).origin!==location.origin)return null;
     if(el.matches('input:not([type=hidden i],[type=checkbox i],[type=radio i],[type=button i],[type=submit i],[type=reset i]),textarea')&&
       (el.value||getComputedStyle(el).webkitTextSecurity!=='none'))return null;
     if(full||boxes.length>=64||el.closest(':disabled,[aria-disabled=true],[inert],[hidden]'))continue;
     const role=el.matches('button,input[type=button i],input[type=submit i],[role=button]')?'button':
       el.matches('a[href]')?'link':el.matches('input[type=checkbox i]')?'checkbox':
       el.matches('input[type=radio i]')?'radio':el.matches('select')?'combobox':
       el.matches('input:not([type]),input[type=text i],textarea')?'textbox':null;
     if(!role)continue;
     const b=el.getBoundingClientRect();
     const x=Math.max(0,Math.floor(b.x)),y=Math.max(0,Math.floor(b.y));
     const w=Math.min(width,Math.ceil(b.right))-x,h=Math.min(height,Math.ceil(b.bottom))-y;
     if(w<4||h<4||getComputedStyle(el).opacity==='0'||!el.contains(document.elementFromPoint(x+w/2,y+h/2)))continue;
     boxes.push({index:boxes.length+1,x,y,width:w,height:h,role});
   }
   if(tall){
     const paint=(${inspectPaint})(all,root.clientWidth,root.scrollHeight);
     if(!paint)return null;
     return {width:root.clientWidth,height:root.scrollHeight,viewport:[width,height],focused:document.hasFocus(),dpr,x:scrollX,y:scrollY,boxes,paint};
   }
   return {width,height,dpr,x:scrollX,y:scrollY,boxes};
 }
 try{
   observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});
   for(const event of events)addEventListener(event,change,true);
   const initial=inspect();
   if(!initial){end();return null}
   globalThis[key]=()=>{
     try{return !changed&&!observer.takeRecords().length&&JSON.stringify(inspect())===JSON.stringify(initial)}
     finally{end()}
   };
   return initial;
 }catch{end();return null}
})`;

const digits = [
  '111101101101111',
  '010110010010111',
  '111001111100111',
  '111001111001111',
  '101101111001001',
  '111100111001111',
  '111100111101111',
  '111001001001001',
  '111101111101111',
  '111101111001111',
];

// Work on a private BGRA copy. Never attach an overlay to the captured page.
function mark(bitmap: Buffer, width: number, height: number, boxes: Box[]) {
  if (bitmap.length !== width * height * 4) throw Error('browser_capture_image_invalid');
  const pixel = (x: number, y: number, white = false) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    bitmap.writeUInt32LE(white ? 0xffffffff : 0xff1747d2, (y * width + x) * 4);
  };
  for (const box of boxes) {
    const { x, y } = box;
    for (let i = 0; i < box.width; i++) {
      pixel(x + i, y);
      pixel(x + i, y + box.height - 1);
    }
    for (let i = 0; i < box.height; i++) {
      pixel(x, y + i);
      pixel(x + box.width - 1, y + i);
    }
    const number = String(box.index);
    const left = Math.max(0, Math.min(x, width - number.length * 8 - 3)),
      top = y >= 14 ? y - 14 : Math.min(y, height - 14);
    for (let i = 0; i < number.length * 8 + 3; i++)
      for (let j = 0; j < 14; j++) pixel(left + i, top + j);
    for (let i = 0; i < number.length; i++) {
      const glyph = digits[Number(number[i])]!;
      for (let j = 0; j < 15; j++)
        if (glyph[j] === '1') {
          const px = left + 2 + i * 8 + (j % 3) * 2,
            py = top + 2 + Math.floor(j / 3) * 2;
          pixel(px, py, true);
          pixel(px + 1, py, true);
          pixel(px, py + 1, true);
          pixel(px + 1, py + 1, true);
        }
    }
  }
}

type Surface = Pick<Electron.WebContents, 'executeJavaScriptInIsolatedWorld' | 'debugger'>;
type Images = Pick<typeof Electron.nativeImage, 'createFromBuffer' | 'createFromBitmap'>;
const busy = new WeakSet<Surface>();
export async function captureBrowserPageImage(
  contents: Surface,
  images: Images,
  options: Options,
  current: () => boolean,
): Promise<Image> {
  const check = () => {
    if (!current()) throw Error('browser_page_read_stale');
  };
  check();
  if (busy.has(contents)) throw Error('browser_page_image_busy');
  busy.add(contents);
  const key = JSON.stringify(randomUUID());
  const run = (code: string) => contents.executeJavaScriptInIsolatedWorld(1004, [{ code }]);
  try {
    let metrics: {
      width: number;
      height: number;
      dpr: number;
      boxes: Box[];
      paint?: PaintEvidence;
      viewport?: [number, number];
    };
    let raw: string;
    let unchanged = false;
    try {
      metrics = await run(`${observe}(${key},${options.kind === 'full'})`);
      if (!metrics) throw Error('browser_page_image_blocked');
      // A CDP clip or captureBeyondViewport can transiently resize the live
      // widget. A long document must already have a complete painted layer.
      const capture = async () => {
        check();
        const reply = await contents.debugger.sendCommand('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: false,
        });
        check();
        if (typeof reply?.data !== 'string' || reply.data.length > 48 * 1024 * 1024)
          throw Error('browser_capture_limit');
        return reply.data;
      };
      if (metrics.paint) {
        if (
          options.kind !== 'full' ||
          !metrics.viewport ||
          metrics.dpr < 1 ||
          metrics.width > 1920 ||
          metrics.height > 8192 ||
          metrics.width * metrics.height > 8388608
        )
          throw Error('browser_capture_limit');
        raw = await captureDocumentLayer(
          contents.debugger,
          { ...metrics, paint: metrics.paint, viewport: metrics.viewport },
          capture,
          check,
        );
      } else {
        raw = await capture();
        if (raw !== (await capture())) throw Error('browser_page_read_stale');
      }
    } finally {
      unchanged = (await run(`globalThis[${key}]?.()===true`).catch(() => false)) === true;
    }
    if (!unchanged) throw Error('browser_page_read_stale');
    check();
    const { width, height, dpr, boxes } = metrics;
    if (
      ![width, height].every((n) => Number.isInteger(n) && n >= 1) ||
      width > 1920 ||
      height > (metrics.paint ? 8192 : 1080) ||
      !Number.isFinite(dpr) ||
      dpr <= 0 ||
      width * height * dpr * dpr > 8388608 ||
      boxes.length > 64
    )
      throw Error('browser_capture_limit');
    let image = images.createFromBuffer(Buffer.from(raw, 'base64'));
    const size = image.getSize();
    if (
      image.isEmpty() ||
      (metrics.paint
        ? (size.width !== width && size.width !== width + 1) || size.height !== height
        : Math.abs(size.width - Math.round(width * dpr)) > 1 ||
          Math.abs(size.height - Math.round(height * dpr)) > 1)
    )
      throw Error('browser_capture_image_invalid');
    if (size.width !== width || size.height !== height) image = image.resize({ width, height });
    if (options.kind === 'annotated') {
      const bitmap = image.toBitmap();
      mark(bitmap, width, height, boxes);
      image = images.createFromBitmap(bitmap, { width, height });
    }
    const bytes = options.format === 'jpeg' ? image.toJPEG(options.quality ?? 85) : image.toPNG();
    if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw Error('browser_capture_limit');
    check();
    return {
      data: bytes.toString('base64'),
      width,
      height,
      mediaType: options.format === 'jpeg' ? 'image/jpeg' : 'image/png',
      ...(options.kind === 'annotated' ? { annotations: boxes } : {}),
    };
  } finally {
    busy.delete(contents);
  }
}
