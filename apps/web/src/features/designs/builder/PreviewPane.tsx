import { useEffect, useMemo, useState } from 'react';
import {
  EMAIL_LIMITS,
  fillMergeFields,
  type EmailDocument,
  type EmailIssue,
  type EmailPreview,
  type MergeValues,
} from '@mailora/shared';
import { Alert } from '../../../components/ui/Alert';
import { Spinner } from '../../../components/ui/Spinner';
import { TabList, tabPanelProps } from '../../../components/ui/Tabs';
import { cn } from '../../../lib/cn';
import { previewEmail } from '../api';
import { DEVICE_WIDTHS, type Device } from './context';
import { IssueList } from './IssueList';

/** Sample values shown in previews; real values are filled in per recipient when sending. */
export function sampleValues(organisationName: string): MergeValues {
  return {
    'contact.first_name': 'Alex',
    'contact.last_name': 'Smith',
    'contact.email': 'alex@example.com',
    'organisation.name': organisationName,
    unsubscribe_url: 'https://example.com/unsubscribe',
  };
}

type Tab = 'email' | 'text' | 'issues';

/**
 * The real rendered email from the API (MJML, sanitised HTML, inlined CSS),
 * shown in a fully sandboxed frame: no scripts, no same-origin access.
 * Re-rendered shortly after the design changes while the preview is open.
 */
export function PreviewPane({
  doc,
  device,
  organisationName,
  onSelectIssue,
}: {
  doc: EmailDocument;
  device: Device;
  organisationName: string;
  onSelectIssue?: (issue: EmailIssue) => void;
}) {
  const [tab, setTab] = useState<Tab>('email');
  const [result, setResult] = useState<EmailPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      previewEmail(doc)
        .then((r) => {
          if (cancelled) return;
          setResult(r);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(err instanceof Error ? err.message : 'The preview failed.');
        })
        .finally(() => !cancelled && setLoading(false));
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [doc]);

  const values = useMemo(() => sampleValues(organisationName), [organisationName]);
  const html = useMemo(
    () => (result ? fillMergeFields(result.html, result.merge, values, 'html') : ''),
    [result, values],
  );
  const text = useMemo(
    () => (result ? fillMergeFields(result.text, result.merge, values, 'text') : ''),
    [result, values],
  );
  const width = DEVICE_WIDTHS[device];
  const kb = result ? Math.round(result.sizeBytes / 1024) : 0;

  return (
    <div className="flex min-h-full flex-col">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-ink-200 bg-white px-4 py-2">
        <TabList
          id="preview"
          label="Preview"
          className="flex gap-1"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'email', label: 'Email' },
            { value: 'text', label: 'Plain text' },
            { value: 'issues', label: `Checks${result ? ` (${result.issues.length})` : ''}` },
          ]}
          tabClassName={(selected) =>
            cn(
              'h-8 rounded-md px-3 text-sm font-medium',
              selected ? 'bg-ink-100 text-ink-900' : 'text-ink-600 hover:text-ink-900',
            )
          }
        />
        <span className="text-xs text-ink-500" aria-live="polite">
          {loading ? (
            <span className="inline-flex items-center gap-1.5">
              <Spinner className="size-3.5" label="Rendering" /> Rendering…
            </span>
          ) : result ? (
            <>
              {kb} KB{' '}
              {result.sizeBytes > EMAIL_LIMITS.clipBytes && (
                <span className="font-medium text-warning-700">· Gmail will clip this email</span>
              )}
              {' · '}Sample data: Alex Smith
            </>
          ) : null}
        </span>
      </div>
      {error && (
        <Alert tone="danger" className="m-4">
          {error}
        </Alert>
      )}
      {result && tab === 'email' && (
        <div
          {...tabPanelProps('preview', 'email')}
          className="flex flex-1 justify-center bg-ink-100 p-4"
        >
          <iframe
            title="Email preview"
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={html}
            className="h-[calc(100vh-10rem)] min-h-96 rounded-md bg-white shadow-md transition-[width]"
            style={{ width: width || '100%', maxWidth: '100%' }}
          />
        </div>
      )}
      {result && tab === 'text' && (
        <pre
          {...tabPanelProps('preview', 'text')}
          className="m-4 rounded-md border border-ink-200 bg-white p-4 font-mono text-xs whitespace-pre-wrap text-ink-800"
        >
          {text}
        </pre>
      )}
      {result && tab === 'issues' && (
        <div {...tabPanelProps('preview', 'issues')} className="m-4 max-w-2xl">
          <IssueList
            issues={result.issues}
            onSelect={onSelectIssue}
            empty="No problems found in the rendered email."
          />
          <p className="mt-4 text-xs text-ink-500">
            These checks catch common problems. They do not guarantee how every email app will
            display the email; test with the apps your audience uses.
          </p>
        </div>
      )}
    </div>
  );
}
