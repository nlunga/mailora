import { Link } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useUrlToken } from '../../lib/use-url-token';
import { AuthLayout } from '../auth/AuthLayout';
import { useMe } from '../auth/session';
import { useConfirmEmailChange } from './api';

/**
 * Landing page for the link sent to a new address (slice 22a). Nothing happens
 * until the person chooses Confirm, so a mail scanner that opens the link, even
 * one that runs the page's script, changes nothing (AUD-394).
 */
export default function ConfirmEmailPage() {
  const token = useUrlToken();
  const confirm = useConfirmEmailChange();
  const me = useMe();

  const continueLink = me.data ? (
    <Link to="/app/settings/account" className="font-medium text-brand-700 hover:underline">
      Back to your account
    </Link>
  ) : (
    <Link to="/login" className="font-medium text-brand-700 hover:underline">
      Sign in
    </Link>
  );

  return (
    <AuthLayout title="Confirm your new email address" footer={continueLink}>
      {!token && (
        <Alert tone="danger">
          This link is incomplete. Open the link from your email again, or start the change again
          from your account settings.
        </Alert>
      )}
      {token && !confirm.isSuccess && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-600">
            Confirm that you want to sign in to Mailora with this address from now on.
          </p>
          {confirm.isError && <Alert tone="danger">{confirm.error.message}</Alert>}
          <div>
            <Button loading={confirm.isPending} onClick={() => confirm.mutate(token)}>
              Confirm new address
            </Button>
          </div>
        </div>
      )}
      {confirm.isSuccess && (
        <Alert tone="success">
          Your email address is now <strong className="break-all">{confirm.data.email}</strong>.
          Sign in with it from now on.
        </Alert>
      )}
    </AuthLayout>
  );
}
