import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Spinner } from '../../components/ui/Spinner';
import { useUrlToken } from '../../lib/use-url-token';
import { AuthLayout } from './AuthLayout';
import { useMe, useVerifyEmail } from './session';

/**
 * Landing page for the emailed verification link. Verification is a POST made
 * by this page, so link scanners that merely fetch the URL do not consume it.
 */
export default function VerifyEmailPage() {
  const token = useUrlToken();
  const verify = useVerifyEmail();
  const me = useMe();
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    verify.mutate(token);
  }, [token, verify]);

  const continueLink = me.data ? (
    <Link to="/app" className="font-medium text-brand-700 hover:underline">
      Continue to Mailora
    </Link>
  ) : (
    <Link to="/login" className="font-medium text-brand-700 hover:underline">
      Sign in
    </Link>
  );

  return (
    <AuthLayout title="Verify your email" footer={continueLink}>
      {!token && (
        <Alert tone="danger">
          This verification link is incomplete. Open the link from your email again, or request a
          new one after signing in.
        </Alert>
      )}
      {token && (verify.isIdle || verify.isPending) && (
        <p className="flex items-center gap-2 text-sm text-ink-600">
          <Spinner label="Verifying" /> Verifying your email address…
        </p>
      )}
      {verify.isSuccess && (
        <Alert tone="success">Your email address is verified. Thanks for confirming.</Alert>
      )}
      {verify.isError && (
        <Alert tone="danger">
          {verify.error.message}
          {me.data && ' You can send a new link from the banner in the app.'}
        </Alert>
      )}
    </AuthLayout>
  );
}
