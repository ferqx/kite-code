import { memo, type ReactNode } from 'react';

/** Host facts include exact receipt, view authority and local disclosure state.
 * Live or unverifiable rows deliberately skip retention. */
export const SettledMessageView = memo(
  function SettledMessageView({ render }: { facts?: readonly unknown[]; render: () => ReactNode }) {
    return render();
  },
  (before, after) =>
    !!before.facts &&
    !!after.facts &&
    before.facts.length === after.facts.length &&
    before.facts.every((fact, index) => Object.is(fact, after.facts?.[index])),
);
