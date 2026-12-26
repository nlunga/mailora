/**
 * Error serializer for logs. Drizzle's DrizzleQueryError embeds every bound
 * parameter in its message ("Failed query: …\nparams: …"), which would put
 * password hashes, emails and token hashes into logs. Strip them, keep the SQL.
 */
interface SerializedError {
  [key: string]: unknown;
  type: string;
  message: string;
  stack: string;
  code?: unknown;
  cause?: SerializedError;
}

const PARAMS_MARKER = '\nparams:';

function stripParams(text: string): string {
  const i = text.indexOf(PARAMS_MARKER);
  if (i === -1) return text;
  const rest = text.slice(i + PARAMS_MARKER.length);
  const nextLine = rest.indexOf('\n');
  return `${text.slice(0, i)}\nparams: [redacted]${nextLine === -1 ? '' : rest.slice(nextLine)}`;
}

export function serializeError(err: unknown, depth = 0): SerializedError {
  if (!(err instanceof Error)) return { type: typeof err, message: '[non-error value]', stack: '' };
  const out: SerializedError = {
    type: err.constructor?.name ?? 'Error',
    message: stripParams(err.message),
    stack: err.stack ? stripParams(err.stack) : '',
  };
  const code = (err as { code?: unknown }).code;
  if (code !== undefined) out.code = code;
  if (err.cause !== undefined && depth < 3) out.cause = serializeError(err.cause, depth + 1);
  return out;
}

interface LoggedRequest {
  method: string;
  url: string;
  host?: string;
  ip?: string;
  socket?: { remotePort?: number };
}

/**
 * Request serializer: Fastify's default logs `req.url` with its query string.
 * Logs leave the server (collectors), so the query is dropped: links that carry
 * tokens there must not put them into logs (ADR-0018).
 */
export function serializeRequest(req: LoggedRequest) {
  const q = req.url.indexOf('?');
  return {
    method: req.method,
    url: q === -1 ? req.url : `${req.url.slice(0, q)}?[query]`,
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket?.remotePort,
  };
}
