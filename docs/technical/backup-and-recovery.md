# Backup and recovery

Everything Mailora knows is in one PostgreSQL database, including the job queues, so one database
backup plus the two env files is a complete copy. The commands and the verified procedures are in
[Operations](../deployment/operations.md#backups); this page explains what they protect and what
they cannot.

## What to keep, and where

| Item                                                                              | In the backup? | Keep it                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All organisations' data, queues, sessions, admin TOTP secrets                     | Yes            | Encrypted, off the server, access restricted                                                                                                                                                                                                                                                                                          |
| `deploy/.env` (database passwords)                                                | No             | Password manager                                                                                                                                                                                                                                                                                                                      |
| `deploy/mailora.env` (`DATA_ENCRYPTION_KEY`, `UNSUBSCRIBE_SECRET`, provider keys) | No             | Password manager. Without `DATA_ENCRYPTION_KEY` every domain needs a new DKIM record; without `UNSUBSCRIBE_SECRET` links in sent emails break. After a rotation (ADR-0034), keep each old key as long as backups taken under it: restore such a backup with that key in `DATA_ENCRYPTION_KEY_PREVIOUS`, and the worker seals it again |
| TLS certificates                                                                  | No             | Re-issued by certbot on a new server                                                                                                                                                                                                                                                                                                  |
| Image-library files (`IMAGE_STORAGE=disk`)                                        | Yes, beside it | `mailora-<time>.images.tar.gz`, taken just after the dump (which is copied off first) and copied after it (ADR-0022)                                                                                                                                                                                                                  |
| Image-library files (`IMAGE_STORAGE=s3`)                                          | No             | The bucket's versioning or the provider's backups                                                                                                                                                                                                                                                                                     |
| Background export files (ADR-0025)                                                | No             | Copies kept 7 days; members ask for them again                                                                                                                                                                                                                                                                                        |

## How backups are made

```mermaid
flowchart LR
  C[cron 02:15] --> B[backup.sh]
  B -->|"pg_dump -Fc as mailora_owner<br/>(bypasses RLS: all tenants)"| F[deploy/backups/*.dump<br/>mode 600]
  F --> V[pg_restore --list<br/>reads back?]
  V -->|ok| X[MAILORA_BACKUP_COPY_CMD<br/>encrypt with age, copy off server]
  V -->|ok| P[delete backups older<br/>than 14 days]
  P -->|"tar of the images volume<br/>(*.tmp left out)"| I[*.images.tar.gz]
  I -->|lists| X
```

- Custom-format `pg_dump`, checked by reading it back before anything else happens.
- Taken as the owner role, which bypasses row-level security, so every organisation is included.
- Copied off the server by a command you provide, encrypted first with a public key so the server
  itself cannot decrypt old backups.
- **Recovery point:** up to a day with daily backups. **Recovery time:** minutes for a small
  database on the same server; a new server adds the set-up steps of the deployment guide.

## How a restore works

```mermaid
sequenceDiagram
  participant O as Operator
  participant R as restore.sh
  participant P as PostgreSQL
  O->>R: restore.sh <file> --yes
  R->>P: restore into mailora_restore (site still running)
  alt damaged file
    R-->>O: FAILED, live database untouched
  else restored
    R->>R: stop Nginx, API, worker
    R->>P: rename mailora → mailora_previous,<br/>mailora_restore → mailora
    R->>P: run migrations (older backups catch up)
    R->>R: start Nginx and API, worker stays stopped
    R-->>O: list work that would run again
    O->>O: pause campaigns, automations, webhooks as needed
    O->>R: docker compose up -d worker
  end
```

The live database is replaced only after the backup restored cleanly, and the old one is kept as
`mailora_previous` until you drop it.

## What a restore cannot bring back

Restoring rewinds the database to the moment of the backup. Two consequences need attention:

1. **Work done after the backup will be done again.** A campaign that was sending when the backup
   was taken does not know who it reached since, so it would email them again; automation steps and
   webhooks repeat the same way. The script lists them; pause or unschedule what should not run
   before starting the worker.
2. **Changes after the backup are lost**, including new contacts, **unsubscribes and suppressions**.
   Re-apply unsubscribes you know of (for example from the provider's suppression list) before
   sending again: emailing someone who unsubscribed is the worst outcome of a restore.

## Testing

Both procedures were verified when they were written: a backup restored into a new volume with
matching row counts, intact role restrictions and row-level security, working sign-in and admin
TOTP; and a damaged file left the live site untouched. Repeat a restore at least every quarter,
and check weekly that the newest backup exists, has a sensible size and arrived off the server.
