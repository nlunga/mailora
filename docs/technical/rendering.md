# Rendering pipeline

One renderer turns an email document into HTML and plain text, for the builder's preview, test
emails and every campaign send (`packages/email`,
[ADR-0006](../adr/0006-email-document-model-and-renderer.md)). It never trusts stored HTML: it
renders from the validated document each time.

## Stages

```mermaid
flowchart LR
  D[Document JSON] --> V[Validate again<br/>shared schema]
  V --> T[Merge tags to<br/>context tokens]
  T --> M[Document to MJML<br/>escaped, no mj-raw]
  M --> S[HTML blocks through<br/>sanitize-html allowlist]
  S --> C[MJML 5 compile<br/>and minify]
  C --> P[Plain text<br/>from the document]
  C --> I[Issues: design checks,<br/>removals, size]
  P --> O[HTML + text + issues]
  I --> O
```

1. **Validate** the document with the shared schema again; the server never assumes the browser did.
2. **Merge tags** in text, links and image addresses become random tokens `{{mlr-<nonce>-<n>}}`,
   each recorded with its context: text (HTML-escaped), whole link (must be a safe URL or it is
   dropped), or part of a link (percent-encoded). Tags anywhere else are removed and reported.
3. **Build MJML** from the document: text and attributes escaped; no `mj-raw` or `mj-include`;
   MJML includes disabled; no web fonts loaded.
4. **HTML blocks**, the only free-form markup, pass through `sanitize-html` with an email allowlist
   of tags, attributes, URL schemes and CSS properties; `url()`, `expression()` and `javascript:`
   are refused in CSS; very deep or very large HTML is dropped. What was removed is reported.
5. **Compile** with MJML 5 and minify (about 30% smaller, which matters for Gmail's 102 KB
   clipping).
6. **Plain text** is generated from the document, not scraped from the HTML.
7. **Conditional rows** (ADR-0026): a row with **Show to** rules is wrapped, in the HTML and the
   text, between `{{mlr-<nonce>-if<n>}}` and `{{mlr-<nonce>-fi<n>}}`, and its rule is recorded as
   `merge.conditions[n]`.

## Per recipient, at send time

The delivery job renders a campaign **once**, then for each recipient fills only the recorded tokens
(`fillMergeFields`):

1. tracking placeholders first (per-recipient signed open and click URLs, [Delivery](./delivery.md));
2. conditional rows kept or dropped for the recipient, before any contact value is inserted (test
   emails keep them all);
3. then merge fields, with the contact's values escaped for each token's context;
4. the subject line through `personaliseText`, which turns control characters into spaces.

Because the nonce is random for each render and tracking is filled before contact data, a contact's
name cannot imitate a token or inject a tracking URL.

## Off the event loop

```mermaid
flowchart LR
  A[API or worker<br/>event loop] -->|render request| Q[Queue, max 20]
  Q --> W[One render thread<br/>worker_threads, heap cap]
  W -->|result| C[(Cache: last 32,<br/>by SHA-256)]
  C --> A
```

| Setting          | Value                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| Threads          | One per process, started on first use, stopped after 5 minutes idle                                               |
| Timeout          | `EMAIL_RENDER_TIMEOUT_MS`, 10 s (plus 15 s for the render that starts the thread); an overrun replaces the thread |
| Heap cap         | `EMAIL_RENDER_MAX_HEAP_MB`: 256 MB by default; 128 MB (API) and 160 MB (worker) in the production Compose file    |
| Queue            | 20 waiting; more, or a wait over three timeouts, is refused with `RENDER_BUSY` (503)                              |
| Cache            | Last 32 results, keyed by a hash of the document and options; identical concurrent requests share one render      |
| Preview endpoint | 60 a minute per user, one render in flight per user; the database transaction closes before rendering             |

Measured on a workstation: a 20-row, two-column email renders in 22 ms warm (p50), 1.2 s for the
first render (thread start and MJML load); event-loop lag stays under 3 ms. In the load test the
worker rendered and sent 181 personalised messages a second on one core
([Load tests](../performance/LOAD_TESTS.md)).

## Known limits

- Outlook for Windows ignores media queries; "mobile only" rows are hidden there with
  conditional comments.
- Social icons are Mailora's own, `/email-icons/v1/<network>.png` on `APP_ORIGIN`, unless
  `EMAIL_SOCIAL_ICON_BASE_URL` points at other copies (AUD-092). Emails already sent point at these
  files: never change or remove one; add a `v2/` folder.
