import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';
import { FullPageLoading, FullPageMessage } from '../../components/ui/FullPageState';
import { Button } from '../../components/ui/Button';
import { useMe } from './session';

/** Renders child routes only for signed-in users; otherwise redirects to sign-in. */
export function RequireAuth() {
  const { data, isPending, isError, refetch } = useMe();
  const location = useLocation();

  if (isPending) return <FullPageLoading />;
  if (isError) {
    return (
      <FullPageMessage title="We couldn't load your account">
        <p className="mb-4">Mailora may be temporarily unavailable.</p>
        <Button variant="secondary" onClick={() => void refetch()}>
          Try again
        </Button>
      </FullPageMessage>
    );
  }
  if (!data) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <Outlet />;
}

/**
 * Sign-in and registration pages: send signed-in users on. This guard, not the
 * form, owns the post-sign-in redirect, because it re-renders as soon as the
 * session is stored and would otherwise race the form's own navigation.
 */
export function PublicOnly() {
  const { data, isPending } = useMe();
  const [params] = useSearchParams();
  if (isPending) return <FullPageLoading />;
  if (data) return <Navigate to={safeNextPath(params.get('next'))} replace />;
  return <Outlet />;
}

/**
 * Post-sign-in destination: only paths on this origin (no open redirects).
 * Resolves the value as a URL rather than pattern-matching it, so tricks such
 * as `//evil`, `/\\evil` or `/\t/evil` cannot escape the origin.
 */
export function safeNextPath(value: string | null): string {
  if (!value || !value.startsWith('/')) return '/app';
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin) return '/app';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/app';
  }
}
