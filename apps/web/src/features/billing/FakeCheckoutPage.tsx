import { useNavigate, useSearchParams } from 'react-router';
import { formatRand } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { apiErrorState } from '../../lib/forms';
import { useFakePayment, useSettleFakePayment } from './api';

/**
 * Stands in for Paystack's payment page in development and tests
 * (BILLING_PROVIDER=fake). The API refuses this provider in production.
 */
export default function FakeCheckoutPage() {
  const [params] = useSearchParams();
  const reference = params.get('reference');
  const payment = useFakePayment(reference);
  const settle = useSettleFakePayment();
  const navigate = useNavigate();

  const finish = (outcome: 'success' | 'failed') =>
    reference &&
    settle.mutate(
      { reference, outcome },
      {
        onSuccess: () =>
          navigate(`/app/settings/billing?reference=${encodeURIComponent(reference)}`),
      },
    );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Test payment"
        description="Development only: no card is charged. In production this is Paystack’s payment page."
      />
      {payment.isPending ? (
        <Spinner className="h-6 w-6" label="Loading payment" />
      ) : payment.isError ? (
        <Alert tone="danger">This payment could not be found.</Alert>
      ) : (
        <Card className="flex max-w-md flex-col gap-4 p-6">
          <p className="text-sm text-ink-600">
            Amount: <strong className="text-ink-900">{formatRand(payment.data.amountMinor)}</strong>
          </p>
          {payment.data.status !== 'pending' ? (
            <Alert tone="info">
              This payment has already been{' '}
              {payment.data.status === 'success' ? 'approved' : 'declined'}.
            </Alert>
          ) : (
            <div className="flex gap-3">
              <Button loading={settle.isPending} onClick={() => finish('success')}>
                Approve payment
              </Button>
              <Button
                variant="secondary"
                disabled={settle.isPending}
                onClick={() => finish('failed')}
              >
                Decline
              </Button>
            </div>
          )}
          {settle.error && <Alert tone="danger">{apiErrorState(settle.error).message}</Alert>}
        </Card>
      )}
    </div>
  );
}
