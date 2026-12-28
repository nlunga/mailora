# ADR-0034: Rotating `DATA_ENCRYPTION_KEY`

- **Status:** Accepted, implemented 2026-12-28
- **Date:** 2026-12-28
- **Brief:** security ("key rotation"). Recorded as out of scope in ADR-0011.

## Context

`DATA_ENCRYPTION_KEY` seals four kinds of secret at rest (ADR-0011): DKIM private keys, automation
webhook secrets, webhook endpoint secrets and saved card authorizations. Until now it could never
change: a new key made every stored value unreadable. A key that may have leaked, or a policy of
regular rotation, needs a way to move to a new key without downtime or data loss.

## Decision

- **Key ids.** During a rotation, values are sealed as `v2.<key id>.<iv>.<tag>.<ciphertext>`. The
  key id is 8 base64url characters of an HMAC-SHA256 under the key, over a label and the
  installation's origin (`APP_ORIGIN`), so it names the key without revealing anything about it,
  and two installations sharing a key get different ids (AUD-579). `v1.<iv>.<tag>.<ciphertext>`
  values, and `v2` values whose id is not recognised (written before the origin changed), are
  opened by trying each configured key, the current one first; the GCM tag rejects a wrong key. A
  recognised id opens with its own key only. Values under an id not recognised are not under the
  current prefix, so a reseal (the one running, or the next rotation's) seals them again.
- **Rollback-safe writing.** Outside a rotation (no previous key) Mailora keeps sealing in the
  `v1` format, which the release before this one reads, so an ordinary rollback is unaffected
  (expand-then-contract). A later release may write `v2` always.
- **Previous keys.** `DATA_ENCRYPTION_KEY_PREVIOUS` (comma-separated, at most 3) holds retired keys,
  set the same on the API and the worker. They only open; everything new is sealed under the
  current key. Production refuses a previous key that repeats the current one or is the
  development key.
- **Sealing again.** While a previous key is set, the worker runs `maintenance.reseal` at start
  and hourly. An ids-only `SECURITY DEFINER` function, which accepts only a key prefix, lists the organisations holding a value not
  under the current key (compared by prefix with `left()`: key ids may contain `_`, a `LIKE`
  wildcard). Each organisation's rows are then read, opened and sealed again inside its own tenant
  transaction, under RLS. A row is written only if its value is still the one read, so a secret
  rotated meanwhile is left alone. The job works for at most 4 minutes a run (checked before every batch), going through the
  organisations in id order 500 at a time, so organisations with unreadable values cannot hold up
  the rest. Several workers starting together create one start job.
- **Knowing when it is done.** The job logs how many values it sealed again and how many
  organisations remain. When none remain it says that `DATA_ENCRYPTION_KEY_PREVIOUS` can be
  removed. A value no configured key opens is logged as an error by table and id only; it keeps
  its organisation in the remaining count, so the previous key is not removed by mistake.
- **A new sealed column** must be added to `SEALED_COLUMNS` and to the function; a test fails when
  a column ending in `_enc` is missing from the list.

## Procedure

1. Generate a new key: `openssl rand -base64 32`.
2. In `deploy/mailora.env`, move the current value to `DATA_ENCRYPTION_KEY_PREVIOUS` and put the
   new one in `DATA_ENCRYPTION_KEY`. Keep both in the password manager.
3. `docker compose up -d api worker`, and check every api and worker container was recreated.
4. Wait for the worker's log line `every stored secret uses the current data key`, logged after
   step 3.
5. Take a database backup (older backups still need the previous key), then remove
   `DATA_ENCRYPTION_KEY_PREVIOUS` and `docker compose up -d api worker` again.

## Consequences

- Rotation needs no downtime: during it, both keys open, and only the current one seals.
- Rotating does not contain a leak: if the key leaked with the data, the secrets themselves must
  be regenerated. While a previous key is configured, someone holding it with write access to the
  database could plant values that the job carries over; keep that window short.
- A rollback is impossible during a rotation, and after one to a release before this ADR.
- Key ids are the same for the same key within an installation; dumps of two installations (two
  origins) do not show whether they share a key (AUD-579). Environments should never share a key
  anyway.
- Backups taken before step 5 hold values under the previous key. Keep that key, with the backups,
  for as long as they are kept.
- Unsubscribe tokens (`UNSUBSCRIBE_SECRET`) still have no rotation; that is a separate secret.
