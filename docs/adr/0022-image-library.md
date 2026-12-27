# ADR-0022: Image library: uploads, optimisation and storage

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** §9 (email builder, brand kits), §2 (modest hardware); slice 11b; AUD-120, AUD-126.

## Context

Until now an email image, a brand kit logo or a landing page image was an address typed by the user.
Most people have nowhere to host an image, the image host sees each team member's IP address when
the builder loads it (AUD-120), and a moved or deleted file breaks emails already sent.

## Decision

The owner chose (2026-12-27): files stored on a disk volume by default with any S3-compatible bucket
as an option; a per-plan storage limit; typed addresses kept, plus "Import from address".

### Storage

An `ImageStore` interface (`apps/api/src/lib/storage`) with two implementations:

- **disk** (default): files under `IMAGE_STORAGE_DIR`, the `images` volume in production. Nginx
  serves them at `/i/` straight from the volume (read only); in development and tests the API
  serves `/i/` itself. Nothing else under `/i/` is served.
- **s3**: any S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO), chosen with
  `IMAGE_STORAGE=s3` and `IMAGE_S3_*`. Mailora writes objects without an ACL; the bucket (or a CDN
  in front of it) must serve them publicly at `IMAGE_PUBLIC_BASE_URL`. Keys are optional, so an
  instance role can be used. Requests time out (5 s to connect, 30 s per request), and checksums are
  sent only where S3 requires them, since several S3-compatible services refuse the SDK's default
  checksum headers. Only a mocked client is tested; try a new provider with one upload first.

A file's key is `xx/<32 random base62 characters>.<jpg|png|gif>` (190 bits; the first two
characters, lower-cased, are a shard directory). Keys are unguessable but not secret: images in
emails are public by nature. A key never changes and a file is never rewritten, so files are served
with `Cache-Control: public, max-age=31536000, immutable` (so a CDN, browser or email-client image
proxy may keep showing a deleted image; the user manual says so), plus `X-Content-Type-Options: nosniff`, a
`default-src 'none'; sandbox` CSP and `Cross-Origin-Resource-Policy: cross-origin` (email clients
and other sites load them). The content type comes from the extension, which comes from the bytes.

### Receiving

An upload's body (up to 10 MiB) is read only once the request may be used (`onRequest`, before the
body is parsed): a signed-in session, a free processing place, `templates:write`, room in the
storage limit and the hourly allowance. Each API process has four places
(`IMAGE_LIMITS.concurrentPerProcess`) for uploads and imports being received or processed; beyond
that the answer is 503 `BUSY` with `Retry-After: 10`, and the app tries again a few times. A body
not received within 60 s closes the connection, and work whose client has gone is skipped when its
turn comes. Nginx streams the body (its spool would be the small tmpfs) and allows two uploads in
progress per address. So at most four bodies (40 MiB) are held at once, whatever the load
(independent review, AUD-421).

### Optimisation

Every upload or import goes through sharp (libvips) in the API process
(`modules/images/process.ts`), one image at a time per process, libvips threads 1, no cache:

- The type is what the bytes are (libvips reads the header), never what the request says. JPEG,
  PNG, GIF and WebP are accepted; SVG (scripts), HEIC, TIFF and anything else are refused (415).
- The decoded size is checked from the header before decoding: at most 40 megapixels (60 for all
  frames of an animation), 413 otherwise. The file itself is at most 10 MiB. An image taller than
  8,000 px once scaled to 1200 px wide is refused too (a strip 1 px wide and millions tall passes the
  pixel limit but ties up processing for half a minute; AUD-422).
- Output: wider than 1200 px (twice the 600 px email width) is scaled down; orientation applied;
  EXIF, GPS, camera, colour-profile (ICC) and XMP metadata removed. Animations stay GIF; transparency, PNG and
  still GIF input become PNG; photos (JPEG, WebP without transparency) become JPEG (mozjpeg, quality
  82, flattened on white). WebP is never output: Outlook and older clients do not show it.
- A 30 s libvips timeout; output over 5 MiB is refused.

Measured peak memory above the process's baseline: a 40-megapixel WebP with transparency about
230 MB (independent review; about 170 MB without), a 40-megapixel PNG about 65 MB, a large JPEG under
20 MB (decoded at a fraction of its size), a 58-megapixel animated GIF under 10 MB (frames stream).
The API container's limit went from 448 MB to 576 MB: its measured peak under load was 116 MB; plus
the worst image, four bodies waiting (40 MiB) and a busy render thread (128 MB heap) comes to about
515 MB. On a 2 GB server this leaves about 370 MB for the system and page cache (was 500 MB).

### Records, limits and deduplication

Migration 0036 adds `images` (organisation, key, name, alt, type, size, SHA-256, source, the import
address, who added it), behind forced row-level security. The application role may insert, select
and delete rows, and update only `name`, `alt` and `updated_at`.

- Storage counts the optimised bytes. The new plan limit `imageStorageMb` (decimal MB) is checked
  under the plan's limit lock before a row is written; over it, uploads are refused with 402
  `PLAN_LIMIT`. Migration 0036 sets Free 100 MB, Starter 1,000, Professional 5,000, Business 20,000,
  Enterprise unlimited (other plans 1,000; the super-admin can change them). The usage page shows
  it with the other meters.
- The same optimised image added twice to one organisation returns the existing one (`duplicate:
true`), by `(organisation_id, sha256)`.
- 200 uploads and imports together per organisation per hour, counted per attempt (in memory, like
  the other per-organisation limits, ADR-0001); plus per-user request limits.
- `templates:read` lists images; `templates:write` adds, renames and deletes them.

The file is written before its row and its row is written in a transaction; if the transaction
fails (the limit, a race on the same image), the file is deleted again. A file can still be left
without a row (the process stops between the two, or a backup is restored and files added after it
remain): the worker's daily `maintenance.storage-sweep` lists files over a day old and queues those
no row has (`app_storage_orphans_queue`, migration 0037; well-formed keys only). Stale temporary
files are removed by the same sweep.

### Deleting files

Deleting an image row, or an organisation, queues its key in `storage_deletions` through a
statement-level trigger (`SECURITY DEFINER`; the application role has no access to the table, only
EXECUTE on the queue functions below, which the API and the worker share as one role: a bug or
injection there could drop or list queued keys, but not delete a live image's file). The worker's
`maintenance.storage-cleanup` job, every minute, takes due keys with a 10-minute lease
(`app_storage_deletions_take`), deletes the files and marks them done; a key that has an image row
again is dropped from the queue instead (migration 0037); a failed delete is retried
with exponential backoff up to a day, and stops after 20 attempts (the row stays, with the last
error, for an operator). Deleting a file is idempotent.

Before deleting, the app lists the emails, templates, brand kits and forms that refer to the file
(`GET /api/images/:id/usage`, a text search of their JSON for the key) and says that they, and
emails already sent, will show a broken image.

### Import from address

`POST /api/images/import` downloads an https:// image server-side with the protections of outbound
webhooks (ADR-0013): only port 443, every DNS answer must be a public address and the connection is
pinned to the checked one, one deadline (15 s) for the whole exchange, the size capped while reading
(10 MiB), and at most three redirects, each checked the same way. The bytes then go through the same
optimisation. The import address is kept on the row.

### Typed addresses and form images

Typed addresses keep working everywhere. Each image field gains "Choose from library", which fills
the address (and an empty alt text from the image's default). A form's landing page image now
accepts http(s) like email images (it was https only), so a library address works in local
development, and the hosted page CSP allows `img-src 'self'` (with `https:` and `data:`). A typed
http address saves but does not show on the hosted page in production (the CSP and mixed-content
rules both block it); the editor's hint says to use https.

### Saved sections (AUD-126)

`GET /api/sections` no longer returns each section's row; `GET /api/sections/:id` does. The builder
fetches a row when the section is hovered, focused or clicked, caches it per version (versions never
change), and fetches the latest when a linked copy is updated.

## Consequences

- Backups now include the images volume: `deploy/scripts/backup.sh` writes
  `mailora-<time>.images.tar.gz` beside the dump, and `restore.sh` adds its files back. With S3, the
  bucket is backed up with the provider's tools.
- AUD-120 is fixed for library images: the builder loads them from Mailora's own address. Typed
  addresses still reach the host they name (`referrerPolicy="no-referrer"` stays).
- An image already used in sent emails cannot be replaced in place; a new upload gets a new address.
- `/i/` is public and not rate limited by Nginx (one email shows many images to many readers).
- One API process optimises one image at a time; a burst of uploads waits its turn rather than
  using more memory.

## Alternatives considered

- **An image proxy for typed addresses** (fetch and cache on view): hides the viewer but not the
  sender's dependence on the host, and adds a fetch path on every view. Not chosen.
- **Optimise in the worker**: keeps sharp out of the API process, but the user waits for a job to
  finish before the image can be used, and the upload must be stored twice. Not chosen; the API's
  one-at-a-time queue bounds the memory instead.
- **Presigned uploads straight to S3**: no optimisation or type check before the file is public.
  Not chosen.
