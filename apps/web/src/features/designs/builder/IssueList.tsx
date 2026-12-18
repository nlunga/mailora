import type { EmailIssue } from '@mailora/shared';
import { cn } from '../../../lib/cn';

const ORDER = { error: 0, warning: 1, info: 2 } as const;

export function IssueList({
  issues,
  onSelect,
  empty,
}: {
  issues: EmailIssue[];
  /** Without it, issues are listed but cannot be jumped to. */
  onSelect?: (issue: EmailIssue) => void;
  empty: string;
}) {
  if (issues.length === 0) return <p className="text-sm text-ink-500">{empty}</p>;
  const sorted = [...issues].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  return (
    <ul className="flex flex-col gap-1.5">
      {sorted.map((issue, i) => {
        const where = issue.blockId ?? issue.columnId ?? issue.rowId;
        const content = (
          <>
            <span
              className={cn(
                'mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase',
                issue.severity === 'error' && 'bg-danger-50 text-danger-700',
                issue.severity === 'warning' && 'bg-warning-50 text-warning-700',
                issue.severity === 'info' && 'bg-ink-100 text-ink-600',
              )}
            >
              {issue.severity}
            </span>
            <span className="text-sm text-ink-800">{issue.message}</span>
          </>
        );
        return (
          <li key={`${issue.code}-${where ?? 'email'}-${i}`}>
            {where && onSelect ? (
              <button
                type="button"
                className="flex w-full items-start gap-2 rounded-md border border-ink-200 bg-white px-3 py-2 text-left hover:border-brand-400"
                onClick={() => onSelect(issue)}
              >
                {content}
              </button>
            ) : (
              <div className="flex items-start gap-2 rounded-md border border-ink-200 bg-white px-3 py-2">
                {content}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
