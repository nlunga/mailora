import { Link } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useUrlToken } from '../../lib/use-url-token';
import { AuthLayout } from '../auth/AuthLayout';
import { useUndoEmailChange } from './api';

/**
 * Landing page for the undo link sent to the previous address (AUD-387).
 * Nothing happens until the person chooses the button, so a mail scanner that
 * opens the link changes nothing.
 */
export default function UndoEmailChangePage() {
  const token = useUrlToken();
  const undo = useUndoEmailChange();

  return (
    <AuthLayout
      title="Undo the email address change"
      footer={
        <Link to="/login" className="font-medium text-brand-700 hover:underline">
          Sign in
        </Link>
      }
    >
      {!token && (
        <Alert tone="danger">This link is incomplete. Open the link from your email again.</Alert>
      )}
      {token && !undo.isSuccess && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-600">
            If you didn’t change your Mailora email address, put this address back. Everyone signed
            in to the account, on any device, is signed out, and the password stops working until
            you choose a new one.
          </p>
          {undo.isError && <Alert tone="danger">{undo.error.message}</Alert>}
          <div>
            <Button loading={undo.isPending} onClick={() => undo.mutate(token)}>
              Put my address back
            </Button>
          </div>
        </div>
      )}
      {undo.isSuccess && (
        <Alert tone="success">
          Your email address is <strong className="break-all">{undo.data.email}</strong> again, and
          everyone has been signed out. We sent a link there to choose a new password: do that
          before you sign in.
          {undo.data.mfaTurnedOff &&
            ' Two-factor sign-in, turned on around the time of the change, is now off: turn it on again once you are signed in.'}
        </Alert>
      )}
    </AuthLayout>
  );
}
