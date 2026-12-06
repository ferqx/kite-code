import { Children, type ReactNode } from 'react';

export function ButtonLabel({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={className ? `button-label ${className}` : 'button-label'}>
      <span className="button-label-text">{children}</span>
    </span>
  );
}

export function buttonLabelChildren(children: ReactNode) {
  if (children == null) return children;
  if (
    typeof children === 'string' ||
    typeof children === 'number' ||
    typeof children === 'bigint'
  ) {
    return children === '' ? children : <ButtonLabel>{children}</ButtonLabel>;
  }
  if (!Array.isArray(children)) return children;

  const nodes: ReactNode[] = [];
  let text = '';
  const appendText = () => {
    if (text.trim()) nodes.push(<ButtonLabel key={`label-${nodes.length}`}>{text}</ButtonLabel>);
    else if (text) nodes.push(text);
    text = '';
  };
  for (const child of Children.toArray(children)) {
    if (typeof child === 'string' || typeof child === 'number' || typeof child === 'bigint') {
      text += child;
    } else {
      appendText();
      nodes.push(child);
    }
  }
  appendText();
  return nodes;
}
