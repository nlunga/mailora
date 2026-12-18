import { parentPort } from 'node:worker_threads';
import type { EmailDocumentInput } from '@mailora/shared';
import { renderEmailDocument, type RenderOptions } from './render.js';

export interface RenderRequest {
  id: number;
  doc: EmailDocumentInput;
  options: Omit<RenderOptions, 'mergeTags'> & { mergeTags?: string[] };
}

parentPort?.on('message', (msg: RenderRequest) => {
  const { mergeTags, ...rest } = msg.options;
  renderEmailDocument(msg.doc, { ...rest, ...(mergeTags ? { mergeTags: new Set(mergeTags) } : {}) })
    .then((result) => parentPort?.postMessage({ id: msg.id, ok: true, result }))
    .catch((err: unknown) =>
      parentPort?.postMessage({
        id: msg.id,
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
});
