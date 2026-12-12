/** A normal Desktop send carries a revision marker for a possible new Run. */
export function canSteerQueuedFollowUp(input: {
  extensionInputs?: unknown;
  selectedSkills?: unknown;
}): boolean {
  if (
    input.selectedSkills !== undefined &&
    (!Array.isArray(input.selectedSkills) || input.selectedSkills.length > 0)
  )
    return false;
  const inputs = input.extensionInputs;
  if (inputs === undefined) return true;
  if (!Array.isArray(inputs)) return false;
  if (inputs.length === 0) return true;
  const [reference] = inputs;
  return (
    inputs.length === 1 &&
    reference !== null &&
    typeof reference === 'object' &&
    Object.keys(reference).length === 3 &&
    reference.extensionId === 'builtin.planning' &&
    reference.definitionVersion === '1' &&
    reference.input !== null &&
    typeof reference.input === 'object' &&
    Object.keys(reference.input).length === 1 &&
    reference.input.mode === 'revision'
  );
}
