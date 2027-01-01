export type ElementLocator = {
  role?: string;
  name?: string;
  kind?: string;
  value?: string;
  index?: number;
  exact?: boolean;
};

// A label is an accessible control name, including computed HTML labels and
// aria-labelledby. Never turn placeholder text or input values into labels.
export function matchesBrowserLocator(
  node: { role: string; name: string },
  locator: ElementLocator,
) {
  const match = (name: string | undefined) =>
    name !== undefined && (locator.exact === false ? node.name.includes(name) : node.name === name);
  if (locator.kind === 'label')
    return (
      match(locator.value) &&
      [
        'textbox',
        'searchbox',
        'combobox',
        'spinbutton',
        'checkbox',
        'radio',
        'switch',
        'listbox',
        'slider',
      ].includes(node.role)
    );
  if (locator.kind === 'text') return match(locator.value);
  return (
    !locator.kind &&
    node.role === locator.role &&
    (locator.name === undefined || match(locator.name))
  );
}
