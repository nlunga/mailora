# ADR-0014: Forms and landing pages: one form definition, API-rendered pages, a small Shadow DOM embed script, double opt-in by default

- **Status:** Accepted, implemented (slice 17, 2026-12-25; independent review findings AUD-217 to AUD-225 applied)
- **Date:** 2026-12-25

## Context

Brief §14 asks for:

- **Forms:** subscription, embedded and pop-up forms, built from form templates, with custom fields and validation.
- **Consent and confirmation:** double opt-in, consent notices and thank-you pages.
- **Landing pages and analytics.**
- **Embedding:** "Support secure embedding on external websites. Keep embedded scripts lightweight."

The constraints:

- 2 vCPU / 2 GB, one PostgreSQL database with forced row-level security (ADR-0003).
- These are the first **public, unauthenticated write endpoints** that create contacts. Anyone on the internet can call them, with any email address.
- Audiences already carry a `double_opt_in` flag (default on). Contacts who unsubscribed may be made subscribed again only by their own confirmation (AUD-045).
- Delivery and tracking store no IP address or user agent (ADR-0012).

The main risks are subscription bombing (using the form to send confirmation emails to a victim), list poisoning, overwriting a real contact's data by typing their address, revealing who is subscribed, and script injection into the host page or into our pages.

## Decisions

### One form definition, three ways to show it

A form (`forms` table) is one definition: fields, texts, style, the audience it subscribes to and the tags it adds. It is shown as:

- **Embedded:** a `<div data-mailora-form="…">` placeholder and the embed script.
- **Pop-up:** the same script, opened after a delay or on exit intent, at most once per visitor per chosen number of days (remembered in `localStorage`, not a cookie).
- **Landing page:** a hosted page at `/f/{publicId}` with a heading, intro text, an optional image and the form.

Every form has a hosted page, so a pop-up or embedded form also works as a plain link, and sites that allow no scripts can use an `<iframe>` of it.

Each form has a random public id (16 characters, base62), not its database id. Only **published** forms answer publicly. Editing a published form changes it in place; there is no draft copy of a live form (forms are small and an edit is one save).

Form templates are built-in presets (newsletter, pop-up offer, event registration, minimal) that fill in fields, texts and style. They are code, not rows, like the email template library.

### Fields

The email field is always present and required. The others: first name, last name, and the organisation's custom fields (text, number, date, yes/no), each with a label, placeholder and a required flag. At most 20 fields. The server validates every value with the same rules as contacts (ADR-0005 types; the shared date rule refuses year 0000).

**Field types (added 2026-12-28).** A form field may say how a custom field is asked for (`input`) and
list its choices (`options`): text as long text, phone, web address, drop-down, single or multiple
choice; number as a rating; yes/no as two options or a box that must be ticked. The answer is stored as
the custom field's own type, so segments, imports and merge tags need no change and there is no
migration (`forms.fields` is JSON). Several choices are stored as one text value, `News, Events`. The
server accepts only choices the form lists. A form saved before this has no `input` and shows the plain
one. File uploads are left out: a public upload needs scanning and storage of its own.

### Public endpoints

All under `/api/f/` (JSON, for the script) and `/f/` (HTML pages). They read no session cookie, so they join the origin check's cookieless paths, and they send CORS headers allowing any origin **without credentials**. A form may list allowed website domains; when it does, submissions whose `Origin` host is not one of them, or the hosted page's own origin, are refused. The check compares hosts only (an `http://` page on a listed domain is accepted), while `frame-ancestors` lists the domains with `https://`. `Origin` is a browser control: a script outside a browser can send any value.

- `GET /api/f/{publicId}`: the definition the script needs (no internal ids except custom field keys), plus a signed issued-at token.
- `POST /api/f/{publicId}`: submit. JSON from the script, or `application/x-www-form-urlencoded` from the hosted page (which works without JavaScript).
- `GET /f/{publicId}`: the hosted page. `GET /f/{publicId}/thanks`: the default thank-you page.
- `GET /f/confirm/{token}`: shows a button; `POST` confirms. A `GET` never confirms, because link scanners open links in emails (as for unsubscribe links, ADR-0010).
- `GET /api/f/embed.js`: the script.

A public id is resolved to its organisation by a `SECURITY DEFINER` function that returns only published forms; everything after that runs under the organisation's tenant context, as every other request does.

### Abuse controls

- **Rate limits:** per IP address for submissions (5 a minute, 30 an hour) and confirmations, IPv6 addresses counted by their /64 (AUD-221); per form, a fixed ceiling of 500 submissions an hour so one form cannot flood an organisation.
- **Bot checks:** a hidden honeypot field, and the signed issued-at token from the definition or the hosted page: a submission sooner than 2 seconds after it, or older than 24 hours, or without it, is refused. A token is not single-use: it may be reused for 24 hours, so it stops naive bots and replays to other forms (it is bound to the form), not a bot that fetches the page. A caught bot gets exactly the answer a person would (AUD-222). No third-party CAPTCHA (privacy, and the embed stays small); one can be added later behind the same check.
- **Confirmation emails:** at most one per address per organisation every 24 hours, whichever audience or form (AUD-217), at most three per address per UTC day across all organisations (a counter holding only the address's SHA-256 hash, reachable only through a `SECURITY DEFINER` function), and none to addresses on the suppression list or that bounced. Extra submissions for that address get the same response, so the form cannot be used to mail a victim repeatedly.
- **Uniform responses:** the response never says whether the address was already known, subscribed or suppressed.

### Contacts, consent and double opt-in

- **New address:** a contact is created with the submitted values.
- **Known address:** only empty fields are filled in. A submission never overwrites a name or field that has a value, because anyone can type anyone's address. Tags are added.
- **Subscription:** if the audience has double opt-in on, the membership becomes `pending` and a confirmation email is sent; the person becomes `subscribed` when they confirm. With double opt-in off, they are subscribed at once. Someone who unsubscribed from the audience before always needs to confirm, whatever the setting (AUD-045). A person who is already subscribed stays subscribed.
- **Consent record:** the contact history gets the event (`pending`, `subscribed`, or `updated` for someone already subscribed) with source `form`, the form's id and name, and the exact consent text shown, as consent evidence. Like other consent events it keeps the IP address, which proves where the consent came from; nothing else about the visitor is stored.
- **Confirmation links** expire after 7 days. The token is random, only its SHA-256 hash is stored, and the email job carries ids only: the worker mints the token when it sends (as platform emails do).
- **Sender:** confirmation emails go through the platform mailer, with the organisation's name in the subject and text, because an organisation may not have a verified sending domain yet. Sending them from the organisation's own domain is a later improvement.

### Thank-you pages

After a submission the person sees the form's success message in place, or is sent to the hosted thank-you page, or to the organisation's own `https://` URL. Double opt-in adds a line asking them to check their inbox. The answer depends only on the form and the audience's setting, never on the address, so on an audience without double opt-in someone who had unsubscribed is not told to check their inbox although a confirmation email is sent to them: telling them would reveal that the address had unsubscribed.

### Embed script

Plain JavaScript, no dependencies, target under 5 KB gzip. It renders each form inside a **Shadow DOM**, so the host page's CSS cannot break the form and the form's CSS cannot leak into the page. It builds DOM nodes with `textContent` only (no `innerHTML`), so no form text can inject markup into the host page. It sends no cookies (`credentials: 'omit'`). The hosted pages and API responses never run organisation-supplied HTML.

### Hosted pages

Rendered by the API from escaped values, with no JavaScript at all and a strict Content Security Policy: `default-src 'none'`, inline styles only, images from `https:` and `data:` URLs, `form-action` limited to the page's own origin. `frame-ancestors` is `*` unless the form lists allowed domains, then those domains. Organisation colours are checked against a hex colour pattern; URLs must be `https://`.

### Analytics

`form_daily_stats` holds per form and day: views (definition or hosted page loads; for pop-ups, only when the pop-up opens, AUD-223), submissions, new contacts and confirmations. Views include bots that load pages and are labelled as such; conversion is submissions divided by views. Counters are upserted at the moment of each event; the rows are small and per form, so contention is limited to one busy form.

### Automations

A new trigger, **submits a form**, starts an automation when a person becomes subscribed through that form: at once without double opt-in, or when they confirm. Someone already subscribed who sends the form again starts nothing, because anyone can type their address (AUD-219).

### Permissions

Forms read and write with the existing `contacts:read` and `contacts:write` permissions: a form creates contacts and subscriptions, which is what `contacts:write` already allows. No new permission or role change.

## Consequences

- The site visitor's browser talks to the API directly, across origins; CORS without credentials and the cookieless path keep sessions out of it.
- Nginx must pass `/f/` as well as `/api/` to the API.
- Rate limits were in memory at first; since ADR-0023 they are counted in PostgreSQL and shared by every API process.
- No CAPTCHA: a determined bot that waits 2 seconds and rotates addresses can still add pending contacts. Pending contacts are never sent campaigns, and the per-address confirmation limit bounds the email. Revisit with real traffic.
- Confirmation emails from the platform address may land in spam more than mail from the organisation's domain.
