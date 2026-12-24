import officeControlsCss from '@kite-ai/ui/desktop/office-controls.css' with { type: 'text' };

export const canvasCss = `${officeControlsCss}
dialog.kite-deck{margin:auto;width:100vw;height:100vh;max-width:none;max-height:none;box-sizing:border-box;padding:0;border:0;background:var(--office-composer);color:var(--office-foreground);font:13px var(--office-font);overflow:hidden}
.kite-deck[open]{display:flex;flex-direction:column}
dialog.kite-deck:focus{outline:none}
.kite-deck .deck-tools{display:flex;flex:none;height:44px;box-sizing:border-box;gap:8px;align-items:center;padding:6px 8px;padding-right:332px;background:var(--office-background)}
.deck-copy{flex:1;min-width:0;container-type:inline-size;display:flex;align-items:center;justify-content:flex-end;gap:8px;color:var(--office-muted);font-size:13px}
.deck-copy>span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.deck-save-group{display:inline-flex;flex:none;align-items:center;gap:0;overflow:hidden;border-radius:999px;background:var(--office-primary)}
.kite-deck .deck-tools .deck-save-group button[data-action]{flex:none;gap:5px;height:28px;padding:0 9px;width:auto;border-radius:0;font-size:13px;background:transparent;color:var(--office-primary-foreground)}
.kite-deck .deck-tools .deck-save-group button[data-action=save-options]{width:27px;padding:0 3px 0 0;position:relative}
.deck-save-group [data-action=save-options]::before{content:'';position:absolute;left:0;height:14px;width:1px;background:currentColor;opacity:.22}
.kite-deck .deck-tools .deck-save-group button[data-action]:is(:hover,[aria-expanded=true]){background:var(--office-primary-hover)}
.deck-save-menu{position:fixed;z-index:12;padding:4px;min-width:120px;background:var(--office-card);border:1px solid var(--office-border);border-radius:12px;box-shadow:0 5px 18px #0003}
.kite-deck .deck-save-menu button[data-action]{justify-content:flex-start;width:100%;height:30px;padding:0 10px;font-size:13px}
@container (max-width:208px){.deck-copy[data-dirty]>span{display:none}}
@container (max-width:156px){.deck-copy .deck-save-caption{display:none}.kite-deck .deck-tools .deck-copy .deck-save-group button[data-action=save-copy]{width:30px;padding:0}}
.kite-deck input{width:55px;cursor:text}
.kite-deck label{display:inline-flex;gap:4px;align-items:center;color:var(--office-muted)}
.kite-deck [role=alert]:not(:empty){color:light-dark(#b42318,#ff9c99);padding:6px 10px;background:var(--office-card)}
.deck-workspace{flex:1;min-height:0;display:flex;position:relative;overflow:hidden}
.kite-deck .deck-scroll{flex:1;min-width:0;display:flex;overflow:auto;padding:26px 18px;overscroll-behavior:contain;overflow-anchor:none}
.kite-deck .deck-scroll[data-fit]{overflow:clip}
.deck-thumbs{font-variant-numeric:tabular-nums}
.deck-page-tools{flex:none;border-left:1px solid var(--office-border);padding-left:6px}
.deck-rail,.deck-panel{background:var(--office-card);border:1px solid var(--office-border);border-radius:14px;padding:8px;display:flex;flex-direction:column;gap:10px;margin:10px 8px;max-height:calc(100% - 20px);box-sizing:border-box}
.deck-rail{flex:none;flex-direction:row;align-items:center;padding:4px 8px;margin:0;gap:6px;border:0;border-top:1px solid var(--office-border);border-radius:0}
.deck-thumbs{display:flex;min-width:0;min-height:0;flex:1;overflow-x:auto;overflow-y:hidden;overscroll-behavior:contain;gap:4px}
.deck-thumbs button{touch-action:none;user-select:none}
.deck-thumbs button[data-drop=before]{box-shadow:inset 3px 0 #3688ec}
.deck-thumbs button[data-drop=after]{box-shadow:inset -3px 0 #3688ec}
.deck-thumbs button{display:flex;gap:6px;align-items:center;width:100%;padding:6px 4px;font-size:13px}
.kite-deck .deck-thumbs button{flex:none;width:auto;min-width:0;padding:4px;gap:4px}
.deck-thumbnail{position:relative;overflow:hidden;background:white;height:48px;max-width:110px;border-radius:4px;pointer-events:none;color-scheme:light;color:#111}
.deck-thumbs button[aria-current=true]{background:#3688ec26;border-color:#3688ec}
.deck-row,.deck-page-tools{display:flex;justify-content:space-between;align-items:center}
.deck-page-tools button,.deck-row button{padding:4px;font-size:13px}
.deck-panel{
  --panel-width:min(288px,calc(100% - 16px));
  --panel-top:clamp(0px,var(--drag-top,0px),100% - 220px);
  position:absolute;top:var(--panel-top);right:clamp(0px,var(--drag-right,0px),100% - var(--panel-width) - 16px);
  z-index:5;width:var(--panel-width);max-height:calc(100% - 20px - var(--panel-top));
  padding:12px 4px 12px 16px;gap:0;overflow:clip;box-shadow:0 4px 18px #0002
}
.deck-panel-body{min-height:0;overflow:auto;scrollbar-gutter:stable;overscroll-behavior:contain;padding-right:8px;scroll-padding-block:4px}
.deck-panel-handle{flex:none;cursor:grab;user-select:none;touch-action:none;padding:4px 12px 8px 0}
.deck-panel-handle[data-dragging]{cursor:grabbing}
.deck-format-block,.deck-format-body{display:grid;gap:9px;min-width:0}
.deck-format-block{padding:16px 0;gap:10px}
.deck-panel .deck-format-block:has(.deck-disclosure){padding:5px 0}
.deck-panel .deck-format-block:has(.deck-disclosure):not(:has(.deck-disclosure[aria-expanded=true])){gap:0}
.deck-panel .deck-format-block:has([data-action=expand-radius]){border-top:1px solid var(--office-border);padding-top:14px}
.deck-pair,.deck-palette{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.deck-pair .deck-format-row button{padding:4px;min-width:0}
.deck-panel .deck-emphasis.deck-format-row{gap:7px;background:transparent!important;padding:0!important}
.deck-emphasis button,.deck-panel button[data-action=chart-type]{border-color:var(--office-border);border-radius:8px}
.deck-panel button[data-action=chart-type]{display:flex;gap:7px;align-items:center}
.deck-type-arrow{margin-left:auto;transform:rotate(90deg)}
.deck-panel button:disabled .deck-type-arrow{display:none}
.deck-panel .deck-format-block:has(.deck-disclosure){scroll-margin-top:6px}
@media(max-height:720px){.deck-panel .deck-format-block{padding-block:9px;gap:7px}}
.deck-panel .deck-palette .deck-paint{border:1px solid var(--office-border);border-radius:8px;padding:3px 6px}
.deck-panel .deck-palette .deck-paint input:not([type=color]){min-width:0;flex:1;background:transparent}
.deck-panel label:has([data-format=spacing]){display:grid;grid-template-columns:1fr;gap:6px}
.deck-panel [data-format=spacing]{width:100%;min-height:30px}
.deck-panel .deck-format-block>strong{font-weight:600}
.deck-format-row{display:flex;align-items:center;gap:3px;min-width:0}
.deck-format-row button{flex:1!important}
.deck-panel .deck-format-row:not(.deck-font,.deck-paint,.deck-font-list){border-radius:8px;padding:2px;background:var(--office-composer)}
.deck-panel .deck-format-row button[aria-pressed=true],.deck-tools button[aria-pressed=true]{color:light-dark(#1958a8,#a3ceff);background:#3688ec29}
.deck-font input[data-format=font]{flex:1;min-width:40px}
.deck-font button[data-action=font-list]{flex:none!important}
.deck-font-list{display:grid;max-height:156px;overflow:auto;overscroll-behavior:contain}
.deck-font-list button{text-align:left}
.kite-deck .deck-paint input[type=color]{width:25px;height:25px;padding:0;cursor:pointer;background:transparent}
.deck-paint input::-webkit-color-swatch-wrapper{padding:0}
.deck-paint input::-webkit-color-swatch{border:1px solid var(--office-border);border-radius:50%}
.deck-paint .deck-no-fill{opacity:.4}
.kite-deck .deck-paint input:not([type]){width:68px;text-transform:uppercase}
.deck-paint label{flex-direction:row-reverse;gap:2px;margin-left:auto}
.kite-deck .deck-paint input[type=number]{width:43px}
.deck-paint button{padding:4px;white-space:nowrap}
.kite-deck .deck-disclosure{display:flex;align-items:center;justify-content:space-between;font-weight:600;padding:2px 0}
.deck-disclosure:after{content:'+'}
.deck-disclosure[aria-expanded=true]:after{content:'−'}
.deck-tools{position:relative;z-index:6}
.kite-deck .deck-action-group{display:flex;flex:none;align-items:center;border-radius:999px;background:var(--office-composer)}
.kite-deck .deck-tools .deck-action-group button[data-action],.kite-deck .deck-tools button.deck-overflow{width:32px;height:32px;padding:0;border:0;border-radius:999px}
.kite-deck .deck-action-group button:enabled:hover,.kite-deck .deck-tools button.deck-overflow{background:var(--office-selected)}
.kite-deck .deck-action-group button:enabled:active,.kite-deck .deck-tools button.deck-overflow:hover{background:var(--office-pressed)}
.kite-deck .deck-tools button.deck-overflow{display:none}
@media(max-width:560px){.kite-deck .deck-tools{padding-right:268px}}
@media(max-width:605px){
  .kite-deck .deck-tools button.deck-overflow{display:inline-flex}
  .kite-deck .deck-action-group{display:none;position:absolute;top:100%;left:6px;max-width:calc(100vw - 12px);overflow:auto;padding:3px;background:var(--office-card);border:1px solid var(--office-border);border-radius:16px;box-shadow:0 4px 14px #0002}
  .kite-deck .deck-overflow[aria-expanded=true]+.deck-action-group{display:flex}
}
@media(max-width:375px){.kite-deck .deck-tools{padding-right:0}.deck-copy,.deck-action-group .deck-save-caption{display:none}.kite-deck .deck-tools .deck-action-group .deck-save-group button[data-action=save-copy]{width:30px;padding:0}}
.deck-resume{position:fixed;right:12px;top:12px;z-index:110;color:var(--office-foreground);background:var(--office-card);border:1px solid var(--office-border);border-radius:8px;padding:6px 12px;cursor:pointer}
.kite-present .deck-resume{display:none}
.deck-insert{position:absolute;top:100%;display:flex;align-items:start;gap:4px;max-width:calc(100vw - 8px)}
.deck-insert .deck-choices{display:grid;padding:5px;gap:1px;min-width:125px;background:var(--office-card);border:1px solid var(--office-border);box-shadow:0 6px 18px #0002;border-radius:12px;overflow:auto;max-height:calc(100vh - 98px)}
.kite-deck .deck-insert button[data-slot]{display:flex;width:100%;align-items:center;justify-content:start;gap:9px;min-height:30px;padding:5px 9px;white-space:nowrap;text-align:left}
.kite-deck .deck-insert button[aria-expanded=true]{background:var(--office-hover)}
.deck-insert button svg:last-child{margin-left:auto}
.deck-pins{position:absolute;inset:0;z-index:2;pointer-events:none}
.deck-show .deck-pins{display:none}
.kite-deck .deck-pins button{position:absolute;transform:translate(-50%,-50%);pointer-events:auto;border-radius:50% 50% 50% 5px;min-width:24px;height:24px;padding:0 4px;color:white;background:#1767cc;border:2px solid white;box-shadow:0 1px 5px #0005;font-weight:600}
.kite-deck .deck-pins button:enabled:hover{background:#104990}
.kite-deck .deck-comment{position:fixed;inset:auto;margin:0;width:min(298px,calc(100vw - 16px));padding:12px 12px 6px}
.deck-comment[open]{display:flex;flex-direction:column;gap:10px}
.deck-comment > *{flex:none;min-width:0}
.kite-deck .deck-comment::backdrop{background:transparent}
.kite-deck .deck-comment textarea.ui-form-control{field-sizing:content;min-height:20px;max-height:110px;background:transparent;white-space:pre-wrap;overflow-wrap:anywhere;padding:0 4px}
.deck-comment textarea::placeholder,.deck-comment-author{color:var(--office-muted)}
.deck-comment-author,.deck-comment .deck-reply{padding:0 4px;white-space:pre-wrap;overflow-wrap:anywhere}
.deck-comment .deck-reply{padding-top:8px;border-top:1px solid var(--office-border)}
.deck-comment [role=alert]:empty{display:none}
.kite-deck .deck-comment button{display:inline-flex;align-items:center;justify-content:center;height:28px;min-width:28px;padding:0 10px;border:0;border-radius:18px;font-weight:500}
.kite-deck .deck-comment [data-action=pin-delete]{order:-1;padding:0;margin-inline-end:auto;color:var(--office-muted)}
@media(forced-colors:none){.deck-comment textarea:focus{outline:none}}
.deck-data{width:min(382px,calc(100vw - 16px))}
@media(forced-colors:none){
  .kite-deck :is(.deck-choices,.deck-data,.deck-data textarea)::-webkit-scrollbar-track:vertical{margin-block:8px}
  .kite-deck :is(.deck-choices,.deck-data,.deck-data textarea)::-webkit-scrollbar-track:horizontal{margin-inline:8px}
  .kite-deck :is(.deck-choices,.deck-data,.deck-data textarea)::-webkit-scrollbar-thumb:vertical{border-right-width:3px}
  .kite-deck :is(.deck-choices,.deck-data,.deck-data textarea)::-webkit-scrollbar-thumb:horizontal{border-bottom-width:3px}
}
.kite-deck .deck-data label{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;margin:12px 0}
.deck-data textarea.ui-form-control{tab-size:8;white-space:pre;min-height:80px;max-height:45vh}
.deck-show .deck-tools,.deck-show .deck-panel,.deck-show .deck-rail,.deck-show .deck-context,.deck-show .deck-outline{display:none!important}
.kite-deck.deck-show .deck-scroll{padding:0;background:black;overflow:hidden}
.kite-deck.deck-show .deck-picture{pointer-events:none}
.deck-present-controls:not([hidden]){display:flex;align-items:center;justify-content:center;gap:10px;padding:6px;background:var(--office-card);font-variant-numeric:tabular-nums}
.deck-panel label{justify-content:space-between}
.deck-panel .deck-row{border-radius:8px;background:var(--office-composer)}
.deck-panel .deck-row:first-child{background:none}
.kite-deck .deck-context{position:absolute;display:flex;align-items:center;gap:2px;padding:3px;max-width:calc(100% - 12px);box-sizing:border-box;overflow-x:auto;scrollbar-width:none;background:var(--office-card);color:var(--office-foreground);border:1px solid var(--office-border);border-radius:11px;box-shadow:0 2px 5px #0000000d,0 6px 16px #00000014;z-index:3}
.kite-deck .deck-context button[data-action=inline-selection]{width:auto;min-width:28px;gap:5px;padding:0 7px;white-space:nowrap;font-weight:500}
.deck-context button[data-action=inline-selection]::after{content:"";position:absolute;right:-5px;height:15px;border-right:1px solid var(--office-border)}
.deck-context button[data-action=inline-selection]{position:relative;margin-right:7px}
@media(max-width:360px){.deck-context .deck-request-label{display:none}}
.kite-deck .deck-turn{top:-21px;left:50%;border-radius:50%;cursor:grab;background:#2771e8;box-shadow:0 0 0 2px white}
.deck-turn:after{content:'';position:absolute;height:16px;left:3px;top:8px;border-left:1px solid #2771e8}
.deck-guide{pointer-events:none;position:absolute;z-index:1}
.guide-x{top:0;height:100%;border-left:1px dashed #f04486}
.guide-y{left:0;width:100%;border-top:1px dashed #f04486}
@media(max-width:580px){
  .deck-panel{padding:8px 4px 10px 12px}
  .deck-panel-handle{padding:2px 8px 6px 0}
  .deck-format-block{padding-top:8px;gap:6px}
}
@media(max-width:520px),(max-height:480px){.deck-rail{padding:3px 4px}.deck-thumbnail{height:34px}.deck-page-tools{padding-left:2px}.kite-deck .deck-tools button{padding:4px}.kite-deck .deck-scroll{padding:24px 10px}}
.kite-deck .deck-page{position:relative;flex:none;margin:auto;box-shadow:0 2px 12px #0002;background:white;touch-action:none;user-select:none}
.deck-picture{position:absolute;inset:0;overflow:hidden;color-scheme:light;color:black}
.kite-deck:not(.deck-show) .deck-page > .deck-picture{overflow:visible}
/* The renderer clips its slide root inline. Keep clipping inside individual objects. */
.kite-deck:not(.deck-show) .deck-page > .deck-picture > div{overflow:visible!important}
.deck-picture [data-object]{cursor:move}
.deck-picture [data-object] *{pointer-events:none!important}
.deck-picture .deck-text{cursor:text}
.deck-picture .deck-text [contenteditable]{outline:none;user-select:text;cursor:text}
@media(max-width:760px){
  .deck-workspace:has(.deck-text) .deck-panel{max-height:calc(100% - 64px - var(--panel-top))}
}
.deck-picture .deck-text ::highlight(deck-selection),.deck-picture .deck-text ::selection{color:currentColor;background-color:rgba(54,136,236,.38)}
.deck-context button[aria-pressed=true]{background:#3688ec55}
.deck-picture .deck-text [data-deck-run]{pointer-events:auto!important;user-select:text;cursor:text;outline:none;caret-color:currentColor}
.deck-picture .deck-text [data-deck-run]:empty{display:inline-block;min-width:1px;min-height:1em;vertical-align:middle}
.deck-picture [data-object]:not(.deck-text):hover{outline:1px solid #3479ec}
.deck-outline{position:absolute;pointer-events:none;border:1.5px solid #2771e8;box-sizing:border-box}
.deck-marquee{position:absolute;pointer-events:none;background:#3688ec22;border:1px solid #459bff;box-sizing:border-box;z-index:2}
.kite-deck .deck-grip{pointer-events:auto;touch-action:none;position:absolute;box-sizing:border-box;transform:translate(-50%,-50%);height:10px;width:10px;background:white;border:1.5px solid #2771e8;border-radius:3px}
.kite-deck [hidden]{display:none!important}
.kite-deck input[type=number]::-webkit-inner-spin-button{appearance:none}
`;
