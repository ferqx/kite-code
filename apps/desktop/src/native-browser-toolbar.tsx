import { BrowserOptionsIcon, Button, SessionBrowserToolbar } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import type {
  NativeBrowserMenuRect,
  NativeBrowserToolbarProps,
} from './native-browser-toolbar-types';

function menuAnchor(element: HTMLElement): NativeBrowserMenuRect {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
}

/** Presentation only: no bridge, observer, browser state or permission owner. */
export function NativeBrowserToolbar({
  data,
  dispatch,
  newTab,
  addressPopup,
}: NativeBrowserToolbarProps & { newTab?: boolean }) {
  const uiText = useTranslation('activity');

  return (
    <SessionBrowserToolbar
      newTab={newTab}
      tools={
        data.optionsAvailable && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={
              data.error || data.optionsIssue
                ? uiText('pageStatusAndOptions')
                : uiText('pageOptions')
            }
            title={data.optionsIssue || data.error || uiText('pageOptions')}
            data-status={data.error || data.optionsIssue ? 'error' : undefined}
            onClick={(event) =>
              dispatch({ type: 'show-options', anchor: menuAnchor(event.currentTarget) })
            }
          >
            <BrowserOptionsIcon />
          </Button>
        )
      }
      address={data.address}
      addressIssue={data.addressIssue}
      addressHistory={data.addressHistory}
      addressPopup={addressPopup}
      loading={data.loading}
      hasPage={data.hasPage}
      canGoBack={data.canGoBack}
      canGoForward={data.canGoForward}
      canNavigate={data.canNavigate}
      onAddressChange={(value) => dispatch({ type: 'address-change', value })}
      onAddressFocus={(focused) => dispatch({ type: 'address-focus', focused })}
      onNavigate={(value) => dispatch({ type: 'navigate', value })}
      onBack={() => dispatch({ type: 'back' })}
      onForward={() => dispatch({ type: 'forward' })}
      onReload={() => dispatch({ type: 'reload' })}
    />
  );
}
