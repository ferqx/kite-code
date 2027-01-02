/** Keep restored focus and text-input heuristics from painting rings after pointer use. */
export function installNativeInputModality(document: Document): () => void {
  // A root attribute invalidates the whole transcript before pointerdown can measure a control.
  let modality = 'pointer';
  const markFocus = () => {
    const element = document.activeElement;
    if (element && element !== document.body && element !== document.documentElement)
      element.setAttribute('data-input-modality', modality);
  };
  const clearFocus = (event: FocusEvent) => {
    (event.target as Element).removeAttribute('data-input-modality');
  };
  const pointer = () => {
    modality = 'pointer';
    markFocus();
  };
  const keyboard = (event: KeyboardEvent) => {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)
    )
      return;
    modality = 'keyboard';
    markFocus();
  };
  markFocus();
  document.addEventListener('focusin', markFocus, true);
  document.addEventListener('focusout', clearFocus, true);
  document.addEventListener('pointerdown', pointer, true);
  document.addEventListener('keydown', keyboard, true);
  return () => {
    document.removeEventListener('focusin', markFocus, true);
    document.removeEventListener('focusout', clearFocus, true);
    document.removeEventListener('pointerdown', pointer, true);
    document.removeEventListener('keydown', keyboard, true);
    document.activeElement?.removeAttribute('data-input-modality');
  };
}
