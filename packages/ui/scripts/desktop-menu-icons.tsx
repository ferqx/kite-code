import { renderToStaticMarkup } from 'react-dom/server';
import { editingMenuIcons, MenuIcon, sidebarMenuIcons } from '../src/desktop/menu-icons';

export function desktopMenuIcons() {
  return Object.entries({ ...sidebarMenuIcons, ...editingMenuIcons }).map(([name, glyph]) => ({
    name,
    svg: renderToStaticMarkup(<MenuIcon glyph={glyph} size={64} strokeWidth={1.75} />),
  }));
}
