import desktopFontsCss from '@kite-ai/ui/desktop/fonts.css' with { type: 'text' };

/** Sandboxed preview documents cannot inherit the renderer’s CSS. Mirror the desktop
 * content tokens here; Electron’s nativeTheme.themeSource drives the active scheme.
 * --office-* names are shared with the existing Office controls. */
export const isolatedPreviewChromeCss = `${desktopFontsCss}
.kite-office-chrome, .kite-file-preview-chrome, .kite-office-preview-document {
  color-scheme: light dark;
  --office-background: light-dark(#fafafa, #181818);
  --office-card: light-dark(#fff, #222);
  --office-composer: light-dark(#fff, #262626);
  --office-composer-border: light-dark(rgb(0 0 0 / 10%), #333);
  --office-foreground: light-dark(#222, #ededed);
  --office-muted: light-dark(#666, #c6c6c6);
  --office-border: light-dark(#e7e7e7, #282828);
  --office-primary: light-dark(#252525, #ededed);
  --office-primary-hover: light-dark(#414141, #ccc);
  --office-primary-foreground: light-dark(#fff, #1c1c1c);
  --office-hover: color-mix(in srgb, var(--office-foreground) 5%, transparent);
  --office-selected: color-mix(in srgb, var(--office-foreground) 7%, transparent);
  --office-pressed: color-mix(in srgb, var(--office-foreground) 9%, transparent);
  --office-font: var(--font-ui);
}
.kite-office-chrome, .kite-file-preview-chrome {
  font: 13px/1.4 var(--office-font);
  color: var(--office-foreground);
}
@media (prefers-color-scheme: dark) {
  .kite-office-chrome, .kite-file-preview-chrome, .kite-office-preview-document {
    --office-hover: color-mix(in srgb, var(--office-foreground) 7%, transparent);
    --office-selected: color-mix(in srgb, var(--office-foreground) 11%, transparent);
    --office-pressed: color-mix(in srgb, var(--office-foreground) 13%, transparent);
  }
}
@media (forced-colors: none) {
  :is(.kite-office-preview-document, .kite-file-preview-chrome)::-webkit-scrollbar,
  :is(.kite-office-preview-document, .kite-file-preview-chrome) ::-webkit-scrollbar {
    width: 8px;
    height: 8px;
    background: transparent;
  }
  :is(.kite-office-preview-document, .kite-file-preview-chrome)::-webkit-scrollbar-track,
  :is(.kite-office-preview-document, .kite-file-preview-chrome) ::-webkit-scrollbar-track,
  :is(.kite-office-preview-document, .kite-file-preview-chrome)::-webkit-scrollbar-corner,
  :is(.kite-office-preview-document, .kite-file-preview-chrome) ::-webkit-scrollbar-corner {
    background: transparent;
  }
  :is(.kite-office-preview-document, .kite-file-preview-chrome)::-webkit-scrollbar-button,
  :is(.kite-office-preview-document, .kite-file-preview-chrome) ::-webkit-scrollbar-button {
    display: none;
  }
  :is(.kite-office-preview-document, .kite-file-preview-chrome)::-webkit-scrollbar-thumb,
  :is(.kite-office-preview-document, .kite-file-preview-chrome) ::-webkit-scrollbar-thumb {
    border: 1px solid transparent;
    border-radius: 9999px;
    background: color-mix(in srgb, var(--office-foreground) 10%, transparent);
    background-clip: padding-box;
  }
  :is(.kite-office-preview-document, .kite-file-preview-chrome)::-webkit-scrollbar-thumb:hover,
  :is(.kite-office-preview-document, .kite-file-preview-chrome) ::-webkit-scrollbar-thumb:hover,
  :is(.kite-office-preview-document, .kite-file-preview-chrome)::-webkit-scrollbar-thumb:active,
  :is(.kite-office-preview-document, .kite-file-preview-chrome) ::-webkit-scrollbar-thumb:active {
    background: color-mix(in srgb, var(--office-foreground) 18%, transparent);
    background-clip: padding-box;
  }
}
`;
export const isolatedOfficeDocumentCss = `${isolatedPreviewChromeCss}
:root.kite-office-preview-document {
  background: var(--office-background);
  color: #000;
}
`;
