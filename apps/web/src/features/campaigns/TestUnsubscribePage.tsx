import { FullPageMessage } from '../../components/ui/FullPageState';

/** Where the unsubscribe link in a test email leads (ADR-0009). */
export default function TestUnsubscribePage() {
  return (
    <FullPageMessage title="This was a test email">
      Unsubscribe links in test emails do nothing. In a real campaign, this link lets the recipient
      unsubscribe straight away.
    </FullPageMessage>
  );
}
