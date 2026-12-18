import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { vi } from 'vitest';

type Handler = (body: unknown) => { status: number; body?: unknown };

/** Stub fetch with per-route handlers keyed by "METHOD /path". Unknown routes fail the test. */
export function routeFetch(routes: Record<string, Handler>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const handler = routes[key];
    if (!handler) throw new Error(`Unexpected request: ${key}`);
    // JSON bodies are parsed; anything else (e.g. an uploaded File) is passed as is.
    const sent = typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body ?? undefined);
    const { status, body } = handler(sent);
    return new Response(status === 204 ? null : JSON.stringify(body ?? {}), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

export function renderRoutes(
  routes: RouteObject[],
  initialPath: string,
  /** Prime the query cache before the first render (e.g. a signed-in session). */
  seed?: (client: QueryClient) => void,
) {
  const router = createMemoryRouter(routes, { initialEntries: [initialPath] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed?.(client);
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={client}>{node}</QueryClientProvider>
  );
  render(wrap(<RouterProvider router={router} />));
  return { router, client };
}
