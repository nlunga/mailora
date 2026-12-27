# Email provider set-up

_For whoever runs the Mailora server._ Organisations using a hosted Mailora can skip to
[Sending domain](./sending-domain.md).

Mailora hands campaign email to an email provider, which delivers it. Choose one provider per
installation. The settings go in `deploy/mailora.env`; the full list is in
[Environment](../deployment/environment.md), and the server-side steps in
[Email and DNS](../deployment/email-and-dns.md).

## 1. Choose a provider

| Option             | Good for                                | Bounces and complaints reported back?                |
| ------------------ | --------------------------------------- | ---------------------------------------------------- |
| **Amazon SES**     | Volume, low cost, automatic suppression | Yes, through SNS: Mailora marks bad addresses itself |
| **Any SMTP relay** | Simplicity; a provider you already use  | No: watch the provider's dashboard                   |

## 2. Configure it

**Amazon SES**

```ini
DELIVERY_PROVIDER=ses
SES_REGION=af-south-1
SES_CONFIGURATION_SET=mailora-events
DELIVERY_RATE_PER_SECOND=14      # within your SES sending rate
```

1. Request production access in SES (new accounts start in the sandbox and can only send to
   verified addresses).
2. Give the worker an AWS identity allowed `ses:SendEmail`, `ses:SendRawEmail`,
   `ses:GetEmailIdentity`, `ses:CreateEmailIdentity`, `ses:DeleteEmailIdentity`,
   `ses:PutEmailIdentityDkimSigningAttributes` and `ses:PutEmailIdentityMailFromAttributes`. You do
   not create domain identities by hand: Mailora registers each organisation's domain when it is
   verified, and sets its MAIL FROM domain to `bounce.<domain>` (ADR-0032).
3. Set up bounce and complaint reporting (step 4 below).

**SMTP relay**

```ini
DELIVERY_PROVIDER=smtp
DELIVERY_SMTP_HOST=smtp.example-relay.com
DELIVERY_SMTP_PORT=587
DELIVERY_SMTP_USER=…
DELIVERY_SMTP_PASSWORD=…
DELIVERY_RATE_PER_SECOND=10      # within the relay's limit
```

Use port 587 with STARTTLS, or 465 with `DELIVERY_SMTP_SECURE=true`. Mailora DKIM-signs each message
with the organisation's own key before handing it over.

## 3. Set the sending rate

`DELIVERY_RATE_PER_SECOND` is how many messages a second the worker hands to the provider. Set it at or
below the provider's limit: going over makes the provider throttle, and Mailora then slows down and
logs a warning. With SES the limit is on the account dashboard and grows as your reputation builds.

## 4. Bounce and complaint reporting (SES)

1. Create an SNS topic, and an SES configuration set that publishes **Bounce**, **Complaint**,
   **Delivery** and **Reject** events to it; name the set in `SES_CONFIGURATION_SET`.
2. Put the topic's ARN in `SES_SNS_TOPIC_ARNS` and recreate the API and worker.
3. Subscribe `https://<your Mailora address>/api/webhooks/ses` to the topic (HTTPS). Mailora confirms
   the subscription itself after checking the signature.

From then on a hard bounce marks the address **bounced** and a complaint marks it **suppressed**;
neither is emailed again.

## 4b. Bounce reporting (SMTP relay)

A relay does not report bounces itself. Give Mailora a mailbox to read them from (ADR-0031):

1. Create a mailbox kept for bounce reports, on a domain of your own (for example
   `bounces@bounce.example.com`, at most 27 characters before the `@`). It must accept plus
   addresses (`bounces+anything@…` delivered to it), and should receive nothing else: Mailora
   deletes the reports it has handled. Messages it does not handle are kept and tagged
   `$MailoraSkipped`; you can read the mailbox without disturbing it.
2. Publish an SPF record for that domain that allows your relay. It becomes the messages' envelope
   sender (Return-Path). SPF then never matches an organisation's own domain, so DMARC passes on
   the DKIM signature alone: the relay must not change messages (no click tracking, added footers
   or re-encoding), or DMARC fails for domains that enforce it.
3. Set, for the worker:

   ```ini
   DELIVERY_BOUNCE_ADDRESS=bounces@bounce.example.com
   DELIVERY_BOUNCE_IMAP_URL=imaps://bounces%40bounce.example.com:<password>@imap.example.com/INBOX
   ```

   Characters such as `@ : / ? # %` in the user name or password are written
   `%40 %3A %2F %3F %23 %25`. Use `imaps`: plain `imap` is refused in production.

4. Recreate the worker. Its log says `bounce mailbox read` when reports were handled, and
   `bounce mailbox could not be read` when it cannot sign in.

The relay must keep Mailora's envelope sender. Many hosted relays replace it with their own bounce
domain; they then keep the reports, and you need their webhooks or SES instead. Complaints are not
read from the mailbox.

## 5. Check it

Test emails go through the platform mail settings, so they do not show the campaign path. Instead,
create an audience containing only yourself (and a colleague on another mail service), verify a
sending domain, and send a real campaign to it ([Scheduling and sending](./scheduling-and-monitoring.md)).
Open the received message's headers ("Show original" in most mail apps) and look for:

```text
dkim=pass header.d=<your sending domain>
dmarc=pass
```
