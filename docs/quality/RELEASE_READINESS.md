# Release-readiness review (slice 21d)

_Reviewed 2026-12-26 against the brief's definition of done (§26), on commit `81d88ae` plus the slice
21d changes._

## Verdict

**Not ready for production yet; ready for a staging deployment.** The application is feature-complete
for the brief's core scope, tested, documented, and has no open P0, P1 or P2 finding. What remains is
what can only be done on real infrastructure, plus decisions that belong to the owner:

1. Deploy to a server, and prove the deployment there: TLS, backups and a restore, monitoring.
2. Send real email through a real provider, from a verified domain.
3. Confirm Paystack's webhook and fields with test keys (AUD-250).
4. The owner accepts, or schedules, the residual risks listed below.

Nothing below is claimed from a passing build alone: each item names its evidence.

## The brief's production-readiness list

| Requirement                                         | Status      | Evidence, or what is missing                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core user journeys work                             | Met (local) | Playwright on desktop and mobile covers the brief's journey: register, organisation, audience, import, build an email, template, campaign, test email, schedule, send, analytics, unsubscribe, suppression. Delivery events (bounces, complaints) are covered by API tests only: they arrive signed from SES, which E2E does not run.                                      |
| Email sending verified through a real provider      | **Not met** | Only through a local SMTP sink. Needed: SES (in its sandbox first) or an SMTP provider, a real domain with DKIM published, a signed message checked by a receiver.                                                                                                                                                                                                         |
| Unsubscribe processing works                        | Met         | E2E: footer link and one-click (RFC 8058). API tests: signed tokens refuse tampering; unsubscribes counted per campaign.                                                                                                                                                                                                                                                   |
| Suppression works                                   | Met         | E2E (new): a suppressed contact is left out of a campaign and receives nothing. API tests: bounces and complaints suppress, imports keep suppressed addresses suppressed.                                                                                                                                                                                                  |
| Domain authentication is documented                 | Met         | [Campaign guide: sending domain](../campaign-guide/sending-domain.md), [user manual: deliverability](../user-manual/deliverability.md), [technical: delivery](../technical/delivery.md).                                                                                                                                                                                   |
| Tenant isolation is tested                          | Met         | Forced RLS tests, and the new route-wide matrix: another organisation's ids in paths and in the bodies of its own resources get nothing and change nothing ([security tests](SECURITY_TESTS.md)).                                                                                                                                                                          |
| Security testing is completed                       | Met (local) | [Security tests](SECURITY_TESTS.md): every route checked for authentication and CSRF, every write for the read-only role, the signed-in routes for cross-tenant access, hostile input where it reaches the handlers (the report says what each check does not cover); dependency audit; secrets scan. Not done: a scan of a deployed server, an external penetration test. |
| Resource utilisation has been measured              | Met         | [Load tests](../performance/LOAD_TESTS.md) on a stack pinned to two cores: 100,000-contact import, 120,000-recipient campaign, 300 concurrent users. Still to measure on the target server (rendering and the builder).                                                                                                                                                    |
| Backup and restore are verified                     | Partly met  | Backup, restore, update and rollback verified on a workstation (slice 21a). Not yet on the server, nor with off-site copies. Recovery point is the last daily backup (AUD-307).                                                                                                                                                                                            |
| Monitoring works                                    | Partly met  | Health checks, the super-admin monitoring page and emailed alerts work locally. An external uptime monitor on `/api/health/worker` is still to be set up (AUD-303).                                                                                                                                                                                                        |
| Deployment is reproducible                          | Partly met  | One Dockerfile and Compose stack, built and checked in CI, verified on a workstation. Not yet deployed to a server; image tags float until pinned by digest (AUD-311). CI passing on GitHub is not yet confirmed.                                                                                                                                                          |
| Documentation is complete                           | Met         | Documentation site: technical docs, generated API reference, user manual, campaign guide, deployment guides. Feature gaps are documented as gaps.                                                                                                                                                                                                                          |
| No critical unresolved defects remain               | Met         | No open P0, P1 or P2 finding (AUD-272 fixed in this slice).                                                                                                                                                                                                                                                                                                                |
| Initial audit completed and register current        | Met         | [Codebase audit](../audits/CODEBASE_AUDIT.md), updated in every slice.                                                                                                                                                                                                                                                                                                     |
| P0 and P1 resolved; lower risks accepted            | **Owner**   | All P0 and P1 are fixed. The lower-severity risks below were accepted or scheduled by the developer; the brief asks for the appropriate decision-maker to accept them.                                                                                                                                                                                                     |
| Major modules passed milestone code review          | Met         | Every slice except slice 4 (job runner: a recorded self-review) had an independent review ([code review log](../CODE_REVIEW_LOG.md)). Slice 21d's is pending.                                                                                                                                                                                                              |
| Security, isolation, performance, recovery evidence | Met (local) | Recorded in the audit's evidence table, the security tests, the load tests and the slice 21a verification.                                                                                                                                                                                                                                                                 |

## Residual risks for the owner to accept or schedule

Open P3 findings:

| Id      | Risk                                                                                               | Suggested decision                                                                                     |
| ------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| AUD-250 | Paystack's webhook signature and fields are implemented from the documentation, not yet seen live  | Must do before taking payments: test keys                                                              |
| AUD-161 | A bounce for a contact deleted meanwhile suppresses nothing, so a re-import could mail the address | Schedule: keep a hashed suppression list                                                               |
| AUD-337 | The audience list counts every membership on each call (about 110 ms at 120,000 contacts)          | Schedule before large customers                                                                        |
| AUD-338 | Contact search reads every contact (about 47 ms at 120,000)                                        | Schedule before large customers                                                                        |
| AUD-126 | The builder loads every saved section with its content (up to about 5 MB)                          | Schedule with the image library (slice 11b)                                                            |
| AUD-362 | Account settings and two-factor sign-in                                                            | Done in slices 22a and 22b. Left: QR code for setup (AUD-399), requiring it per organisation (AUD-400) |
| AUD-002 | Local Node version below ESLint's stated floor (development machine only)                          | Accept                                                                                                 |

Mitigated, and worth knowing: AUD-307 (unsubscribes made after the last backup are lost on restore;
the restore guide says how to re-apply them, or back up more often).

The 52 open, accepted or partly fixed P4 findings are listed in the [audit](../audits/CODEBASE_AUDIT.md);
none affects another organisation's data or a member's permissions.

Features from the brief not built yet (see the [project status](../PROJECT_STATUS.md)): two-factor
sign-in for ordinary accounts, platform email through provider APIs, background exports,
conditional content, A/B, transactional and RSS campaigns, image uploads, key rotation.

## Before go-live, in order

1. Confirm CI passes on GitHub.
2. Deploy to the server with the [deployment guide](../deployment/README.md); pin image digests
   (AUD-311); obtain TLS certificates.
3. Restore a backup on the server and check it; set up off-site copies.
4. Point an uptime monitor at `/api/health/worker`; grant the first administrator with the CLI.
5. Verify a real sending domain end to end and send through SES's sandbox to test addresses;
   self-host the social icons (AUD-092).
6. Confirm Paystack with test keys (AUD-250) and run `billing:sync-plans`.
7. Measure email rendering and the builder on the server.
8. The owner accepts or schedules the residual risks above.
