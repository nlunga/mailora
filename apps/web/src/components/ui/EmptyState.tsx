import type { ReactNode } from 'react';
import { Card } from './Card';
import { IconTile } from './IconTile';
import { Icon, type IconName } from './Icon';

/** Nothing here yet: what belongs here, and the way to add the first one. */
export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Card className="flex flex-col items-center px-6 py-14 text-center">
      <IconTile size="lg">
        <Icon name={icon} className="size-6" />
      </IconTile>
      <h2 className="mt-4 text-base font-semibold text-ink-900">{title}</h2>
      {children && <div className="mt-1 max-w-md text-sm text-ink-600">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </Card>
  );
}
