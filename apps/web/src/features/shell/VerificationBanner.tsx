import { useResendVerification, useSession } from '../auth/session';

/** Reminds unverified users to confirm their address, with a resend action. */
export function VerificationBanner() {
  const me = useSession();
  const resend = useResendVerification();
  if (me.user.emailVerified) return null;

  return (
    <div
      role="status"
      className="border-b border-warning-600/20 bg-warning-50 px-4 py-2.5 text-sm text-warning-700 sm:px-6 lg:px-8"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          Confirm your email address. We sent a link to <strong>{me.user.email}</strong>.
        </span>
        {resend.isSuccess ? (
          <span className="font-medium">New link sent.</span>
        ) : (
          <button
            type="button"
            className="font-medium underline underline-offset-2 hover:no-underline disabled:opacity-60"
            disabled={resend.isPending}
            onClick={() => resend.mutate()}
          >
            {resend.isPending ? 'Sending…' : 'Resend link'}
          </button>
        )}
        {resend.isError && <span>{resend.error.message}</span>}
      </div>
    </div>
  );
}
