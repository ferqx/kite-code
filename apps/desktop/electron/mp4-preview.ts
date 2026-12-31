import { isolatedPreviewChromeCss } from './isolated-preview-chrome';
import { nativeText } from './native-copy';
import { nativeLocale } from './native-language-host';

export function mp4PreviewDocument() {
  return `<!doctype html><html lang="${nativeLocale()}" class="kite-file-preview-chrome"><meta charset="utf-8">
<meta name="color-scheme" content="light dark"><style>
${isolatedPreviewChromeCss}
body{margin:0;background:var(--office-background);font:14px/1.5 var(--office-font)}
main{box-sizing:border-box;min-height:100vh;display:grid;place-items:center;padding:12px}
video{width:100%;max-height:calc(100vh - 24px);aspect-ratio:16 / 9;object-fit:contain;background:#111}
#video-error{position:relative;z-index:1;grid-area:1 / 1;padding:16px;text-align:center;background:var(--office-background);border-radius:8px}
video{grid-area:1 / 1}
button{color:inherit;background:var(--office-card);border:1px solid var(--office-border);border-radius:6px;padding:4px 12px;font:inherit}
</style><main><video id="video" controls preload="metadata" playsinline disablepictureinpicture disableremoteplayback
  controlslist="nodownload nofullscreen noremoteplayback" aria-label="${nativeText('mp4VideoPreview')}" src="video.mp4"></video>
<div id="video-error" hidden><p role="status">${nativeText('cannotPlayThisMp4RetryOrOpenIt')}</p><button id="video-retry" type="button">${nativeText('retry')}</button></div></main>
<script>
const video = document.getElementById('video');
const failure = document.getElementById('video-error');
function showFailure() { video.style.visibility = 'hidden'; failure.hidden = false; }
video.addEventListener('error', showFailure);
if (video.error) showFailure();
document.getElementById('video-retry').addEventListener('click', () => {
  failure.hidden = true;
  video.style.visibility = '';
  video.load();
  video.focus({preventScroll:true});
});
document.addEventListener('visibilitychange', () => { if (document.hidden) video.pause(); });
addEventListener('pagehide', () => video.pause());
</script></html>`;
}
