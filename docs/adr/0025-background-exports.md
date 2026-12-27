# ADR-0025: Background exports

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** §3 (contacts: "Export contacts"), the reports' exports, and the audit log (ADR-0024).

## Context

Contacts and a campaign's recipient activity could be exported only by streaming a CSV file in the
request (`GET /api/contacts/export.csv`, `GET /api/campaigns/:id/activity.csv`). That works for
thousands of rows. For hundreds of thousands, the browser waits minutes on one request, a proxy
timeout or a closed laptop loses the file, and the API holds a connection and a transaction open
for the whole time. The audit log (ADR-0024) had a page but no export at all.

## Decision

### What is exported

Three kinds, defined in `packages/shared/src/exports.ts`:

| Kind                | What it holds                                                        | Needs                               |
| ------------------- | -------------------------------------------------------------------- | ----------------------------------- |
| `contacts`          | The contacts list's filters (search, audience, tag, segment, status) | `contacts:export`                   |
| `campaign_activity` | One campaign's recipients and what each did                          | `contacts:export`, `analytics:read` |
| `audit`             | The audit log's filters (category, member, from, to)                 | `audit:read`                        |

The files are built by the same code as the streaming exports, which now share it
(`modules/exports/sources.ts`): the same columns, a byte-order mark for spreadsheets, and cells
that could run as formulas neutralised. The audit export shows staff actions as the page does
(ADR-0024): "Mailora staff", with no administrator, reason, details or address. The streaming
routes stay, for scripts and small lists; the app's **Export** buttons now ask for background
exports.

### Asking for one

`POST /api/exports` (10 a minute per user) checks every permission the kind needs and everything
the request names: an audience, tag or segment must be the organisation's, and so must the
campaign (404 otherwise). Under a per-person advisory lock it counts the person's exports: at
three waiting or being built, or ten kept (waiting, being built or ready), it answers 429
`TOO_MANY_EXPORTS`. It then stores the request, records the audit entry
(`contacts.export_requested`, `campaign.activity_export_requested` or `audit.export_requested`,
"… export asked for": the file may yet fail), and queues the job, all in one transaction: there is
no export without its job, nor a job without its row. The answer is 202 with the export's summary.
The log's **Exports** category lists these, the direct downloads and `export.downloaded`.

### Building it

The worker's `exports.build` queue (one at a time, no retries) runs `buildExport`:

1. It claims the export (`queued` to `running`). A job for an export that is not waiting (run
   twice, already built, or deleted) does nothing.
2. It reads page by page (1,000 rows), each page in its own transaction through `asMember`, which
   checks again that the person is still a member, unlocked, of an active organisation, with
   two-factor sign-in if the organisation requires it, and with every permission the kind needs.
   A person removed or demoted while their export is built gets a failed export, with the reason
   in words, and no file.
3. Before each page it also stops if the export is no longer `running` (deleted, or failed by the
   cleanup), if the queue aborted the job (its hour is up, or the worker is stopping: the export
   fails, asking to try again), or if the exports volume has less than 1 GB free (the volume shares
   the host's disk with PostgreSQL). A file over 512 MB fails, asking for filters.
4. Lines go through a stream pipeline to a file in a work folder on the exports volume
   (`<EXPORT_STORAGE_DIR>/.work`), so a write error (a full disk) fails the export instead of the
   worker process. The containers' `/tmp` is a 64 MB tmpfs, too small for a large export; on disk
   the finished file is then moved into place, not copied.
5. It stores the file under a random key and marks the export ready, valid for seven days. In the
   same transaction it queues an email to the person saying the export is ready, with a link to
   **Exports** and nothing of the data: no file is attached.
6. If the export was deleted while it was built, the stored file is deleted at once.
7. When the build ends, however it ends, the contacts search text is removed from the stored
   request (it is often an email address), leaving only that there was a search, as in the audit
   log.
8. An unexpected error marks it failed with a generic message, deletes anything stored, and fails
   the job, which keeps the error. The worker logs each build's outcome with ids and counts only.

### Who can see it

An export belongs to the person who asked for it. Row-level security on `data_exports` matches
both the organisation and the person (`app_current_user_id()`), so other members, owners included,
cannot list, download or delete it, and the routes filter the same way. Downloads
(`GET /api/exports/:id/download`, 30 a minute) go only through the API, which checks the
permissions again: someone whose role changed since gets 403. A download that is not ready is 409
`EXPORT_NOT_READY`; a past one is 410 `EXPORT_EXPIRED`. Each download is audited
(`export.downloaded`), once the file has opened: a download refused because the file is gone is
not recorded. The answer has `Content-Disposition: attachment`, `Cache-Control: no-store`
and `X-Content-Type-Options: nosniff`.

### Where the files live

`EXPORT_STORAGE=disk` (the default) keeps them in `EXPORT_STORAGE_DIR`, in folders readable only by
the process (0700) as files of 0600; Compose mounts the `exports` volume in the API and the worker,
never in Nginx. `EXPORT_STORAGE=s3` uses `EXPORT_S3_BUCKET`, with the image library's region,
endpoint and credentials. Objects are written without an ACL, so the bucket must be private, and
it may not be the image bucket, which is public (the configuration refuses that). Even with `s3`,
builds write their work files on the exports volume. The bucket must not keep old versions
(versioning off, or a lifecycle rule expiring non-current versions within a day): a deletion on a
versioned bucket only hides the object, and the retention below would not hold. Keys are
`ab/<32 letters and digits>.csv`, checked before any file or bucket call.

### How long it is kept

The hourly `maintenance.export-cleanup` job:

- expires ready exports past their seven days (`app_expire_exports`, `SECURITY DEFINER`): the row
  stays, marked expired, and the file is deleted;
- fails builds still running 75 minutes after they started (a build is stopped at an hour, so one
  still running was cut off by a crash or a kill) and exports waiting a day for a worker, and
  deletes failed and expired exports after 30 days (`app_purge_old_exports`);
- deletes any stored file older than eight days, whatever a row says: a crash between storing and
  recording, or a deletion that failed, cannot keep a file past its time for long;
- deletes work folders of crashed builds older than a day.

Deleting an export (`DELETE /api/exports/:id`) deletes its row and then its file. Someone who
leaves an organisation can no longer reach their exports there (the routes need membership), and
nobody else can read them; they expire like any other. Deleting the organisation deletes the rows;
its files are then removed by the sweep of strays, within eight days.

Deleting a contact does not reach into export files already built: a deleted contact may stay in
a ready file until it expires (seven days). That is the person's own copy, made before the
deletion, as a file they had downloaded would be.

## Alternatives considered

- **Email the file.** Rejected: it would put personal data in mailboxes, outside Mailora's control,
  for good.
- **Signed download links (S3 presigned URLs).** Rejected: a link works for whoever holds it, and
  the permission check at download time is lost.
- **Exports visible to every admin.** Rejected: an export is a copy of personal data made by one
  person, and who else may see it is their choice to make by sharing the file, not Mailora's.
- **Keep files until deleted.** Rejected: seven days covers the use (download it) and limits what
  sits around.

## Consequences

- A person who loses access while an export waits gets nothing more: the build and the download
  both check again.
- Exports are not in backups (`deploy/scripts/backup.sh` leaves the volume out): they are copies,
  kept seven days, and can be asked for again.
- A file whose deletion failed, or whose organisation was deleted, can stay up to eight days in
  all before the sweep removes it.
- Disk use is bounded per person (ten exports of at most 512 MB), not per organisation; the 1 GB
  free-space floor protects the database's disk. Size the volume for the members who export.
- A download the server refuses (expired, or no longer allowed) shows as a failed download in the
  browser; the **Exports** list is read again two seconds after **Download**, so its state updates.
- With `s3`, the API and the worker still need the exports volume, for work files.
- The time zone of a file name is UTC (`contacts-2026-12-27.csv`).
