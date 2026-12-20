import desktopFontsCss from '@kite-ai/ui/desktop/fonts.css' with { type: 'text' };

/** Sandboxed preview documents cannot inherit the renderer’s CSS. Mirror the desktop
 * content tokens here; Electron’s nativeTheme.themeSource drives the active scheme.
 * --office-* names are shared with the existing Office controls. */
export const isolatedPreviewChromeCss = `${desktopFontsCss}
.kite-office-chrome, .kite-file-preview-chrome, .kite-office-preview-document {
  color-scheme: light dark;
  --office-background: light-dark(#fff, #1d1d1d);
  --office-card: light-dark(#fff, #242424);
  --office-composer: light-dark(#f2f2f2, #2e2e2e);
  --office-foreground: light-dark(#222, #e0e0e0);
  --office-muted: light-dark(#5e5e5e, #acacac);
  --office-border: light-dark(#e3e3e3, #363636);
  --office-primary: light-dark(#252525, #dedede);
  --office-primary-hover: light-dark(#101010, #eee);
  --office-primary-foreground: light-dark(#fff, #1d1d1d);
  --office-hover: rgb(0 0 0 / 4%);
  --office-selected: rgb(0 0 0 / 8%);
  --office-pressed: rgb(0 0 0 / 10%);
  --office-font: var(--font-ui);
}
.kite-office-chrome, .kite-file-preview-chrome {
  font: 13px/1.4 var(--office-font);
  color: var(--office-foreground);
}
@media (prefers-color-scheme: dark) {
  .kite-office-chrome, .kite-file-preview-chrome, .kite-office-preview-document {
    --office-hover: rgb(255 255 255 / 5%);
    --office-selected: rgb(255 255 255 / 9%);
    --office-pressed: rgb(255 255 255 / 10%);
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
