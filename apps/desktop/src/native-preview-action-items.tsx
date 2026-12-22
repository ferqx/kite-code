import { DropdownMenuItem, DropdownMenuSeparator } from '@kite-ai/ui/desktop/dropdown-menu';
import { Fragment } from 'react';
import type { BuiltInFilePreviewAction } from './file-preview-actions';
import type { PreviewApplicationIcons, PreviewMenuOption } from './native-preview-menu-bridge';
import './native-preview-open-menu.css';

const terminalGlyph = 'M4 5h16v14H4zM7 9l3 3-3 3m6 0h4';
const glyphs: Record<BuiltInFilePreviewAction | 'github' | 'save', string> = {
  vscode: 'm8 8-4 4 4 4m8-8 4 4-4 4m-3-9-2 10',
  default: 'M4 5h16v14H4zM4 9h16',
  terminal: terminalGlyph,
  wsl: terminalGlyph,
  reveal: 'M3 7h6l2 2h10v10H3zM3 7V5h6l2 2h8v2',
  github: 'M13 5h6v6m0-6-8 8m-1-7H5v13h13v-5',
  save: 'M12 4v11m-4-4 4 4 4-4M4 16v4h16v-4',
};

export function NativePreviewActionItems({
  options,
  applicationIcons,
  onSelect,
}: {
  options: readonly PreviewMenuOption[];
  applicationIcons?: PreviewApplicationIcons;
  onSelect(value: string): void;
}) {
  return options.map(({ value, label, disabled, icon: associatedIcon }) => {
    const icon =
      associatedIcon ??
      (applicationIcons && Object.hasOwn(applicationIcons, value)
        ? applicationIcons[value as keyof PreviewApplicationIcons]
        : undefined);
    const glyph = Object.hasOwn(glyphs, value)
      ? glyphs[value as keyof typeof glyphs]
      : glyphs.default;
    return (
      <Fragment key={value}>
        {value === 'terminal' && <DropdownMenuSeparator />}
        <DropdownMenuItem disabled={disabled} onSelect={() => onSelect(value)}>
          <span className="native-preview-open-item-icon" data-action={value} aria-hidden="true">
            {value === 'default' ? (
              <span className="native-system-default-app-icon" />
            ) : icon ? (
              <img alt="" src={icon} width="16" height="16" />
            ) : (
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinejoin="round"
                strokeLinecap="round"
              >
                <path d={glyph} />
              </svg>
            )}
          </span>
          <span className="native-preview-open-item-label">{label}</span>
        </DropdownMenuItem>
      </Fragment>
    );
  });
}
