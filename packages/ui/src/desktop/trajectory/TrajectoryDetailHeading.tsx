import type { ReactNode } from 'react';
import { DockSectionHeading } from '../DockSectionHeading';
import { useTranslation } from '../i18n';
import { RightSidebarCloseButton } from '../RightSidebar';

export interface TrajectoryDetailDisclosure {
  contentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function TrajectoryDetailHeading({
  title,
  context,
  disclosure,
  onClose,
}: {
  title: string;
  context?: ReactNode;
  disclosure?: TrajectoryDetailDisclosure;
  onClose: () => void;
}) {
  const localize = useTranslation('content');

  return (
    <header className="trajectory-detail-heading">
      {disclosure ? <DockSectionHeading title={title} {...disclosure} /> : <h3>{title}</h3>}
      <div className="trajectory-detail-context">{context}</div>
      <RightSidebarCloseButton
        label={localize('trajectoryDetailHeadingClose', { 0: String(title) })}
        onClose={onClose}
      />
    </header>
  );
}
