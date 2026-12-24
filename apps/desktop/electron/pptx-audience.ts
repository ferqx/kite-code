import { BrowserWindow, type Rectangle, screen } from 'electron';

type Frame = { image: string; sequence: number };
type Evaluate = <T = unknown>(code: string) => Promise<T>;

// The audience process receives only flattened slide pixels, never the document,
// speaker notes, editor markup or a capture of the surrounding desktop.
export async function showAudience(
  evaluate: Evaluate,
  signal: AbortSignal,
  bounds: () => Rectangle,
) {
  let audience: BrowserWindow | undefined;
  function close() {
    const old = audience;
    audience = undefined;
    if (old && !old.isDestroyed()) old.destroy();
  }
  signal.addEventListener('abort', close, { once: true });
  function send(key: string) {
    if (!signal.aborted)
      void evaluate('globalThis.kiteDeck?.audienceKey(' + JSON.stringify(key) + ')').catch(close);
  }
  try {
    while (!signal.aborted) {
      const frame = await evaluate<Frame | null>('globalThis.kiteWaitForAudience()');
      if (signal.aborted) break;
      if (!frame) {
        close();
        continue;
      }
      try {
        if (
          !Number.isSafeInteger(frame.sequence) ||
          typeof frame.image !== 'string' ||
          frame.image.length > 32_000_000 ||
          !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(frame.image)
        )
          throw Error('slide_image');
        if (!audience) {
          const { x, y, width, height } = screen.getDisplayMatching(bounds()).workArea;
          const win: BrowserWindow = new BrowserWindow({
            show: false,
            title: 'Kite · PowerPoint',
            autoHideMenuBar: true,
            backgroundColor: '#000000',
            frame: false,
            x: x + Math.round(width * 0.1),
            y: y + Math.round(height * 0.1),
            width: Math.round(width * 0.8),
            height: Math.round(height * 0.8),
            webPreferences: {
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              devTools: false,
              partition: 'kite-slide-' + crypto.randomUUID(),
            },
          });
          audience = win;
          win.setMenu(null);
          win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
          win.webContents.on('will-navigate', (event) => event.preventDefault());
          win.on('closed', () => {
            if (audience === win) {
              audience = undefined;
              send('Escape');
            }
          });
          win.webContents.on('before-input-event', (event, input) => {
            if (input.type !== 'keyDown' || input.alt || input.control || input.meta) return;
            if (
              /^(Escape|Arrow(Left|Right|Up|Down)|Page(Up|Down)|Home|End|Enter|Backspace| |[0-9bBwW])$/.test(
                input.key,
              )
            ) {
              event.preventDefault();
              send(input.key);
            }
          });
          const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>body{background:black;margin:0;overflow:hidden}img{width:100vw;height:100vh;object-fit:contain;user-select:none;pointer-events:none}</style><img alt="">`;
          await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
          if (signal.aborted) break;
          if (win.isDestroyed()) continue;
          const listen = async () => {
            while (audience === win && !signal.aborted) {
              const key = await win.webContents.executeJavaScript(
                `new Promise(resolve=>{document.oncontextmenu=e=>e.preventDefault();document.onpointerup=e=>{if(e.isTrusted)resolve(e.button===2?'ArrowLeft':'ArrowRight')}})`,
              );
              if (win === audience) send(key === 'ArrowLeft' ? key : 'ArrowRight');
            }
          };
          void listen().catch(() => {
            if (win === audience) win.close();
          });
        }
        const win = audience;
        await win.webContents.executeJavaScript(
          `(async()=>{const img=new Image();img.src=${JSON.stringify(frame.image)};await img.decode();document.querySelector('img').replaceWith(img)})()`,
        );
        if (
          !win.isVisible() &&
          !signal.aborted &&
          (await evaluate<boolean>('globalThis.kiteAudienceCurrent(' + frame.sequence + ')')) &&
          audience === win &&
          !win.isDestroyed()
        ) {
          win.setFullScreen(true);
          win.show();
        }
      } catch {
        close();
        if (!signal.aborted) await evaluate('globalThis.kiteDeck?.showFailed()');
      }
    }
  } finally {
    close();
    signal.removeEventListener('abort', close);
  }
}
