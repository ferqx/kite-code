import type * as React from 'react';
import { useSharedLabels } from '../../../shared-labels';

function Spinner({
  size,
  style,
  'aria-hidden': ariaHidden,
  'aria-label': ariaLabel,
  ...props
}: React.ComponentProps<'span'> & { size?: number }) {
  const labels = useSharedLabels();
  const ringProps = {
    'data-slot': 'spinner',
    style: size === undefined ? style : { width: size, height: size, ...style },
    ...props,
  };
  if (ariaHidden === true || ariaHidden === 'true')
    return <span {...ringProps} aria-hidden="true" />;
  return (
    <span
      {...ringProps}
      role="status"
      aria-hidden={ariaHidden}
      aria-label={ariaLabel ?? labels('spinnerLoading')}
    />
  );
}

function ButtonSpinner({ active }: { active: boolean }) {
  return (
    <Spinner aria-hidden="true" size={14} data-button-spinner data-active={active || undefined} />
  );
}

export { ButtonSpinner, Spinner };
