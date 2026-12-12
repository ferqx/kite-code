/** Render only the bundled UI glyphs. No SVG parser or React runtime is needed in Main. */
export async function buildMacosMenuIcons(): Promise<Record<string, string>> {
  if (process.platform !== 'darwin') return {};
  const { desktopMenuIcons } = await import('../../../packages/ui/scripts/desktop-menu-icons');
  const { default: sharp } = await import('sharp');
  const entries = await Promise.all(
    desktopMenuIcons().map(async ({ name, svg }) => {
      const png = async (size: number) =>
        (await sharp(Buffer.from(svg)).resize(size, size).png().toBuffer()).toString('base64');
      return [name, [await png(16), await png(32)]];
    }),
  );
  return { __KITE_DESKTOP_MACOS_MENU_ICONS__: JSON.stringify(Object.fromEntries(entries)) };
}
