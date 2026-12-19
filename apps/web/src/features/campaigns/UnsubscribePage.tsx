/**
 * Where a campaign's unsubscribe link leads (ADR-0010). Opening the page
 * changes nothing (link scanners open links too); the button unsubscribes.
 * Mail clients that support one-click unsubscribe skip this page entirely.
 */
import { useParams } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { FullPageLoading, FullPageMessage } from '../../components/ui/FullPageState';
import { useUnsubscribe, useUnsubscribeInfo } from './api';

export default function UnsubscribePage() {
  const { token = '' } = useParams<{ token: string }>();
  const info = useUnsubscribeInfo(token);
  const unsubscribe = useUnsubscribe(token);

  if (info.isPending) return <FullPageLoading label="Checking your link" />;
  if (info.isError) {
    return <FullPageMessage title="This link does not work">{info.error.message}</FullPageMessage>;
  }
  const { organisationName, audienceName } = info.data;
  const list = audienceName ? `${organisationName} – ${audienceName}` : organisationName;

  if (info.data.unsubscribed || unsubscribe.isSuccess) {
    return (
      <FullPageMessage title="You’re unsubscribed">
        You won’t receive any more emails from <strong>{list}</strong>. If this was a mistake, sign
        up again on their website.
      </FullPageMessage>
    );
  }

  return (
    <div className="mx-auto flex min-h-[50vh] max-w-md flex-col justify-center px-6">
      <Card className="flex flex-col gap-4 p-6">
        <h1 className="text-lg font-semibold text-ink-900">Unsubscribe?</h1>
        <p className="text-sm text-ink-700">
          You’ll stop receiving emails from <strong>{list}</strong>.
        </p>
        {unsubscribe.isError && <Alert tone="danger">{unsubscribe.error.message}</Alert>}
        <Button loading={unsubscribe.isPending} onClick={() => unsubscribe.mutate()}>
          Unsubscribe
        </Button>
      </Card>
    </div>
  );
}
