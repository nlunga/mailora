# ADR-0006: Emails are structured documents rendered by MJML in a worker thread

- **Status:** Accepted, implemented (slice 9)
- **Date:** 2026-12-18

## Context

The email builder (slice 10) is the product's flagship. Templates (slice 11), campaigns (slice 12) and automations (slice 16) all send what it produces. Brief §9 requires a structured,
validated source of truth rather than stored HTML, and output that works across email clients:
responsive layout, inlined CSS, Outlook support, a plain-text alternative and accessible markup.
The target host is 2 vCPU / 2 GB RAM, and rendering is CPU-bound.

## Options considered

1. **Store HTML** (edited with a WYSIWYG editor): simple, but any markup can be saved, so every
   email needs sanitising and client-compatibility checks at send time. Structural editing
   (columns, mobile stacking) is fragile.
2. **A structured document rendered by hand-written table HTML:** full control, but it means
   re-implementing years of email-client workarounds (Outlook VML buttons, MSO conditionals,
   media queries for Gmail, Yahoo and others).
3. **A structured document compiled to MJML, rendered by MJML 5.**

## Decision

Option 3.

**Document model** (`packages/shared/src/email/`). It is shared by the API and the browser.

- Shape: `version: 1`, then settings, then rows, then columns (1–4, with optional widths that
  must add up to 100%), then blocks.
- Block types: heading, text, image, button, divider, spacer, social, menu, video (a linked
  thumbnail) and HTML.
- Text is structured rich text: paragraphs and lists of inline spans with bold, italic,
  underline, strike and link marks. It is never stored as markup.
- Every value that reaches markup is constrained:
  - colours are `#rrggbb`;
  - fonts come from a fixed list of web-safe stacks;
  - sizes are bounded integers and ids match `[A-Za-z0-9_-]`;
  - links are http(s), mailto, tel or a merge tag, with no quotes, spaces or angle brackets;
  - image sources are http(s).
- Drafts may be incomplete. Missing links or images are reported by `lintEmailDocument`, not
  rejected, so the builder can save work in progress.
- Limits: 100 rows, 50 blocks per column, 500 blocks in total, 20 KB per HTML block. The API's
  256 KB body limit also applies.
- Responsive settings: rows stack on mobile by default (`stackOnMobile: false` keeps them side by
  side), and a row can be shown on desktop only or mobile only. Unsized images fill the width on
  phones.

**Merge tags.**

- Syntax: `{{ name }}` or `{{ name | fallback }}`. Fallbacks cannot contain markup characters
  (`< > " \` `` ` ``).
- Names: the standard contact fields, `organisation.name`, `unsubscribe_url` and
  `contact.<custom field key>`.
- In links, a tag must either be the whole link or follow `https://`, `mailto:` or `tel:`. A
  whole-link tag's fallback must itself be a safe link.
- The rendered HTML never contains the author's tags. Each tag found in a text, link or
  image-address field (or in HTML-block text and `href`) becomes a token
  `{{mlr-<random nonce>-<n>}}`. Its context is recorded:
  - **text:** HTML-escaped;
  - **whole link:** must be an http(s), mailto or tel URL, or it is dropped (or replaced by the
    fallback);
  - **URL part:** percent-encoded.
- `fillMergeFields(html, merge, values)` replaces only those tokens. A tag can never span markup
  and a contact's value can never become markup or a `javascript:` link. The nonce is random per
  render, so typed text cannot imitate a token. Tags in other HTML attributes are removed and
  reported. This design replaced a regex over finished HTML after the independent review found
  two injections (AUD-093, AUD-094).
- Subject lines use `personaliseText`, which turns control characters into spaces.
- Lint reports tags the organisation does not have, malformed tags, and a missing unsubscribe
  link.

**Renderer** (`packages/email`, `@mailora/email`, server-only).

- `renderEmailDocument` validates its input with the schema again; `documentToMjml` builds MJML
  from the validated document:
  - text is HTML-escaped and attribute values are escaped;
  - no `mj-raw` or `mj-include` is ever emitted, and MJML includes are disabled explicitly;
  - web fonts are not loaded (no third-party font requests).
- HTML blocks are the only free-form markup. HTML nested more than 32 levels deep is dropped,
  as is HTML beyond 1,500 elements across all blocks (the minifier's cost grows with it).
  They pass through `sanitize-html` with an
  email-oriented allowlist of tags, attributes, URL schemes and CSS properties. CSS values may not
  contain `url()`, `expression()` or `javascript:`. What was removed is reported back as issues.
- MJML 5 compiles with `validationLevel: 'soft'` and minifies the output. The minified output is
  about 30% smaller, which matters for Gmail's 102 KB clipping.
- The plain-text alternative is generated from the document, not scraped from the HTML.
- Issues returned: lint findings, sanitiser removals, MJML validation errors and the Gmail size
  warning.

**Rendering never runs on the API's event loop.**

- `createRenderPool` runs renders one at a time in a single `worker_threads` worker, so rendering
  uses at most one of the two cores. The worker runs with a 256 MB heap cap.
- MJML (about 100 MB resident) is loaded on first use, and the worker exits after 5 minutes idle.
- Each render has a timeout (10 s by default, `EMAIL_RENDER_TIMEOUT_MS`, plus 15 s for the render
  that starts a worker); a render that overruns has its worker replaced.
- The queue is bounded at 20, and overflow is refused with 503 `RENDER_BUSY`; renders that wait
  more than three timeouts are refused too.
- The last 32 results are cached in memory (frozen), keyed by a SHA-256 of the document and
  options. Identical concurrent requests share one render.
- In development the worker loads the TypeScript sources through tsx; built code uses
  `dist/render-worker.js`.

**API.** `POST /api/email/preview` takes a document and an optional subject and returns HTML,
text, issues, size and the merge fields. It requires `templates:read`, is rate-limited to 60
requests a minute per user with one render in flight per user (claimed before any `await`), and checks merge tags against the organisation's own custom fields. The database
transaction is closed before rendering starts.

## Consequences

- One renderer serves previews now and sending later. Templates and campaigns will store the
  document (JSONB) and render at save or send time, never trusting stored HTML.
- The schema is versioned (`version: 1`). Future changes need a migration function, not
  silent reinterpretation.
- MJML brings 41 moderate npm advisories, all through its dependencies (`css-what` via
  cheerio/juice, `glob` and `minimatch`), with no fixed MJML release (AUD-091). Mailora never
  passes user-written CSS selectors or file globs to them:
  - HTML blocks lose `<style>` and `class`;
  - includes are disabled.
- Social icons default to MJML's images on Mailjet's CDN, a third-party request when the email is
  opened. `EMAIL_SOCIAL_ICON_BASE_URL` points them at self-hosted copies (AUD-092).
- Measured locally (macOS, Node 22, built code) on a 20-row, two-column email of 124 KB:
  - first render 1.2 s (worker start and MJML load);
  - warm renders p50 22 ms, p95 34 ms;
  - event-loop lag while rendering at most 2.2 ms;
  - process RSS 76 MB before, about 175–210 MB while the worker is active, and 93 MB after the
    idle shutdown.

  These figures are not yet confirmed on the target VPS.

- Outlook for Windows ignores media queries. Rows marked "mobile only" are hidden there with
  `mso-hide`, and "desktop only" rows show on every Outlook layout. This is best effort.
