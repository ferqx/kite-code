import { OfficeButton } from '@kite-ai/ui/desktop/office-controls';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// The serialized DOM controller and the browser bundles use the same trusted template.
export const officeButtonHtml = renderToStaticMarkup(
  createElement(OfficeButton, { variant: 'ghost', size: 'xs' }),
);
