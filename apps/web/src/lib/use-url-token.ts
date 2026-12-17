import { useEffect, useState } from 'react';

/**
 * Read the one-time `token` query parameter once, then remove it from the
 * address bar so it is not kept in history, bookmarks or Referer headers.
 */
export function useUrlToken(): string | null {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token'));
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('token')) return;
    url.searchParams.delete('token');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, []);
  return token;
}
