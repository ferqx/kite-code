// The frame document is fixed. React mounts only reviewed controls and text in its body.
export const frameDocument = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none';connect-src 'none';frame-src 'none';object-src 'none'">
<style>
*{box-sizing:border-box;letter-spacing:0}
[hidden]{display:none!important}
html,body{height:100%;margin:0}
html{color-scheme:light;--frame-ink:#222;--ui-scrollbar-width:8px;--scrollbar-thumb:color-mix(in srgb,var(--frame-ink) 10%,transparent);--scrollbar-thumb-hover:color-mix(in srgb,var(--frame-ink) 18%,transparent);overflow:auto;scrollbar-gutter:stable both-edges;background:var(--canvas,transparent)}
html:has(body[data-dark]){color-scheme:dark;--frame-ink:#e0e0e0}
html[data-standalone]{--canvas:#f5f6f7;--dot:#38434b14}
html[data-standalone] body{isolation:isolate}
html[data-standalone]:has(body[data-dark]){--canvas:#161819;--dot:#d0dbe411}
@media(forced-colors:none){
@supports not selector(::-webkit-scrollbar){html,.plot,textarea{scrollbar-width:thin;scrollbar-color:var(--scrollbar-thumb) transparent}}
::-webkit-scrollbar{width:var(--ui-scrollbar-width);height:var(--ui-scrollbar-width)}
::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}
::-webkit-scrollbar-button{display:none}
::-webkit-scrollbar-thumb{border:1px solid transparent;border-radius:9999px;background:var(--scrollbar-thumb);background-clip:padding-box}
::-webkit-scrollbar-thumb:hover{background-color:var(--scrollbar-thumb-hover)}
html[data-standalone] body::before{content:"";position:fixed;inset:0;pointer-events:none;z-index:-1;background:radial-gradient(circle,var(--dot) .55px,transparent 1px) center top/24px 24px}
body:has(.chart)::before{opacity:.5}
}
body{font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI",sans-serif;color:#252525;--surface:#fff;--muted:#717171;--hover:#0000000a;--active:#00000010;--shadow:0 6px 22px #0000000b;--inverse:#fff;--ink:#222;--text:#242424;}
body[data-dark]{--surface:#30302f;--muted:#b1b1af;--hover:#ffffff0e;--active:#ffffff17;--shadow:0 6px 24px #0000001f;--inverse:#1a1a1a;--ink:#efefed;--text:#e8e8e6;color:var(--text)}
button,input,textarea,select{font:inherit;color:inherit;border:0;background:transparent;min-width:0;letter-spacing:0}
button,select{cursor:pointer}
button{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:5px 8px;border-radius:20px}
button:disabled{cursor:default;opacity:.34}
button:not(:disabled):hover,select:hover{background:var(--hover)}
:focus-visible{outline:2px solid var(--tone);outline-offset:2px}
textarea:focus,input:focus{outline:none}
svg{display:block;flex:none}
.surface{min-height:100%;color:var(--text);--tone:var(--ink);--on-tone:var(--inverse)}
.surface[data-accent=jade]{--tone:#167a61;--on-tone:white}
.surface[data-accent=blue]{--tone:#2965bc;--on-tone:white}
.surface[data-accent=rose]{--tone:#b2345e;--on-tone:white}
[data-dark] .surface[data-accent=jade]{--tone:#68c1a5;--on-tone:#14251e}
[data-dark] .surface[data-accent=blue]{--tone:#80aeef;--on-tone:#152638}
[data-dark] .surface[data-accent=rose]{--tone:#ef90ac;--on-tone:#33141d}
.composition{display:flex;align-items:center;justify-content:center;padding:22px clamp(12px,5%,54px)}
.trial{width:min(100%,780px);min-width:0;display:grid;gap:14px}
.bubble{background:var(--active);border-radius:18px;padding:8px 14px;max-width:min(90%,480px);white-space:pre-wrap;overflow-wrap:anywhere;justify-self:end}
.box{background:var(--surface);display:flex;gap:5px;align-items:flex-end;flex-wrap:wrap;box-shadow:var(--shadow);padding:var(--space);border-radius:var(--radius);position:relative}
.box textarea{display:block;flex:1 1 120px;min-height:var(--send);max-height:110px;field-sizing:content;resize:none;line-height:22px;font-size:15px;padding:max(3px,calc((var(--send) - 22px)/2)) 10px;overflow-wrap:anywhere}
.box textarea::placeholder,.search input::placeholder{color:var(--muted)}
.box .round{width:var(--send);height:var(--send);padding:0;flex:none;color:var(--muted)}
.box button.go{color:var(--on-tone);background:var(--tone)}
.box button.go:enabled:hover{filter:brightness(1.1)}
.box select{height:var(--send);padding:0 22px 0 6px;color:var(--muted);appearance:none;max-width:100%;border-radius:8px}
.box option{background:var(--surface);color:var(--text)}
.mode{position:relative;display:flex;align-items:center;max-width:100%}
.mode svg{position:absolute;right:4px;pointer-events:none;color:var(--muted)}
.box[data-tall] textarea{flex-basis:100%;min-height:66px;order:-1}
.box[data-tall] .go{margin-left:auto}
.box .attach{position:relative;display:flex;border:0;padding:0;margin:0}
.addmenu{display:grid;position:absolute;z-index:1;bottom:calc(100% + 6px);right:0;min-width:145px;background:var(--surface);border-radius:8px;padding:6px;box-shadow:0 5px 20px #0002}
.addmenu button{justify-content:start}
[data-tall] .addmenu,.box[data-left] .addmenu{left:0;right:auto}
.file{padding:6px 11px;justify-self:start;background:var(--active);max-width:100%;overflow-wrap:anywhere}
@media(max-width:425px){.box textarea{flex-basis:100%;order:-1}.box .go{margin-left:auto}.box .addmenu{left:0;right:auto}.box{gap:3px}.box select{font-size:13px}}
.navigation{display:flex;justify-content:center;padding:14px 10px}
.rail{display:flex;flex-direction:column;align-items:stretch;max-width:100%;background:var(--surface);border-radius:8px;box-shadow:var(--shadow);padding:12px 10px;gap:2px}
.rail header,.search,.rail .item{display:flex;align-items:center;gap:8px}
.rail header{font-size:15px;font-weight:600;padding:0 0 7px 9px;justify-content:space-between}
.rail .search{border-radius:18px;color:var(--muted);background:var(--hover);padding:5px 11px;margin:1px 2px 6px}
.search input{width:100%;padding:0;color:var(--text)}
.rail h3{font-size:12px;font-weight:500;color:var(--muted);margin:9px 9px 3px}
.rail .item{padding:4px 4px 4px 10px;min-height:38px;gap:5px}
.rail[data-dense] .item{min-height:30px;padding-block:1px;font-size:13px}
.rail .item:hover,.rail .item:focus-within{background:var(--hover)}
.rail .item[data-active]{background:color-mix(in srgb,var(--tone) 10%,transparent)}
.item button:first-child{padding:2px 0;justify-content:flex-start;flex:auto;min-width:0;text-align:left;overflow-wrap:anywhere}
.rail .item button:first-child:hover{background:transparent}
.item time{color:var(--muted);font-size:11px;white-space:nowrap}
.pin{padding:5px;opacity:0;color:var(--muted)}
.item:hover .pin,.pin:focus-visible,.pin[aria-pressed=true]{opacity:1}
.pin[aria-pressed=true]{color:var(--tone)}
.empty{color:var(--muted);padding:15px;text-align:center}
.chart{display:grid;align-content:center;gap:12px;padding:18px 24px;overflow-wrap:anywhere;min-width:0}
.chart header{display:flex;flex-wrap:wrap;gap:6px;align-items:baseline;justify-content:space-between}
.chart header small{color:var(--muted);font-size:13px}
.plot{overflow-x:auto;padding:14px 0}
.series{position:relative;display:grid;grid-template-columns:repeat(var(--count),minmax(0,1fr))}
.series svg{position:absolute;inset:0;width:100%;height:168px;color:var(--tone);pointer-events:none}
.series button{padding:0 3px;display:flex;flex-direction:column;border-radius:6px;justify-content:start;align-items:stretch;text-align:center;gap:10px;line-height:1.45;overflow-wrap:anywhere;font-size:12px;color:var(--muted)}
.series button[aria-pressed=true]{background:var(--active);color:var(--text)}
.track{height:168px;position:relative;flex:none}
.track i{display:block;position:absolute;left:50%;transform:translateX(-50%);width:min(58%,46px);background:var(--tone);opacity:.78;border-radius:4px}
.track i.dot{width:9px;height:9px;border-radius:50%;transform:translate(-50%,-50%);opacity:1}
.series button:hover i,.series button[aria-pressed=true] i{opacity:1}
.track b{position:absolute;left:0;right:0;font-size:11px;color:var(--text);font-weight:500;font-variant-numeric:tabular-nums}
</style></head><body></body></html>`;
