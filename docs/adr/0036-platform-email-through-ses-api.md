# ADR-0036: Platform email through the Amazon SES API

- **Status:** Accepted, implemented 2026-12-28
- **Date:** 2026-12-28
- **Brief:** operations. Chosen by the owner: "SES API only".

## Context

Platform email (verification, password reset, invitations, security notices) has gone through
SMTP only. An installation that delivers campaigns with Amazon SES (`DELIVERY_PROVIDER=ses`, ADR-0010)
had to create separate SES SMTP credentials for it: a second secret to store and rotate, beside
the AWS identity the worker already has.

## Decision

- `MAIL_TRANSPORT=ses` sends platform email through the SES v2 API (`SendEmail` with a raw
  message), with the worker's existing AWS identity and `SES_REGION`. The message is built as
  with SMTP (nodemailer's SES transport), including `Auto-Submitted: auto-generated`.
- `MAIL_SES_CONFIGURATION_SET` optionally names a configuration set for platform email only, and
  may not be the campaigns' set, whose events Mailora reads: platform events would match no
  campaign (answered with retries for two minutes, then dropped). Without it SES applies the
  sending identity's default set, which is the campaigns' set when `MAIL_FROM`'s domain is also a
  sending domain registered by Mailora; name a platform set then.
- The SDK is loaded on first use (a failed load is tried again at the next send), a request is
  bounded (5 s to connect, 30 s to answer, one attempt), and a refusal fails the send so the job's
  own retry applies, as with SMTP. The job records SES's error name (such as `MessageRejected` or
  `AccessDeniedException`), never its message, which may quote the address.
- Empty settings in the env file count as unset, so the SMTP lines may stay in place.
- In production `MAIL_TRANSPORT=ses` needs `SES_REGION` and no `SMTP_HOST`, and refuses the
  development sender (`@localhost`). `smtp` stays the
  default; `log` is still refused in production.

## Consequences

- One AWS identity covers campaigns and platform email (`AWS_ACCESS_KEY_ID` and
  `AWS_SECRET_ACCESS_KEY`, or a role, also with `DELIVERY_PROVIDER=smtp`); it needs `ses:SendEmail`
  and `ses:SendRawEmail` for `MAIL_FROM`'s domain, which must be a verified SES identity (verified
  outside Mailora, like any platform address), and for the platform configuration set's ARN when
  one is named.
- Platform email shares the account's SES sending rate with campaigns: leave headroom under
  `DELIVERY_RATE_PER_SECOND`. A throttled send is retried by the job.
- SES's sandbox applies to platform email too: until the account leaves it, only verified
  recipients receive sign-up and reset emails.
- Platform email bounces are not tracked by Mailora (as with SMTP); a configuration set with its
  own destination can record them in AWS.
