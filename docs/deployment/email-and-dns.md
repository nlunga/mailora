# Email and DNS

Mailora sends two kinds of email, through settings in `deploy/mailora.env`
([Environment](environment.md)):

| Kind           | Examples                                                                    | Settings                                          | Sender                                             |
| -------------- | --------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------- |
| Platform email | Verification, password reset, invitations, form confirmations, admin alerts | `MAIL_FROM`, `SMTP_*`                             | Your own address, e.g. `no-reply@mail.example.com` |
| Campaign email | Campaigns, test emails, automation emails                                   | `DELIVERY_PROVIDER`, `DELIVERY_SMTP_*` or `SES_*` | Each organisation's verified sending domain        |

> Not yet verified with a real provider (see the [status note](README.md)). The first sends on a
> new server are the verification: check that they arrive, where they land, and that the headers
> show `dkim=pass`.

## 1. Choose a provider

**An SMTP relay** (any provider with authenticated SMTP and TLS): simplest. Set both platform and
campaign email to it, port 587 with STARTTLS (or 465 with `*_SECURE=true`). Bounces and complaints
are not reported back to Mailora with a relay: watch the provider's dashboard.

**Amazon SES** (`DELIVERY_PROVIDER=ses`): reports deliveries, bounces and complaints back to
Mailora, which suppresses bad addresses automatically. Platform email can go through the SES API
too (`MAIL_TRANSPORT=ses`, ADR-0036): the same AWS identity and `SES_REGION`, no SMTP credentials.
`MAIL_FROM`'s domain must be verified in SES, and while the account is in SES's sandbox only
verified recipients get sign-up and reset emails. Without `MAIL_SES_CONFIGURATION_SET`, SES uses the sending identity's default set, which is the
campaigns' set if `MAIL_FROM`'s domain is also one of your sending domains in Mailora: name a set
for platform email alone then (the campaigns' own set is refused, since Mailora reads its events),
and allow `ses:SendEmail` on its ARN. Platform email shares SES's sending rate with campaigns. SES's SMTP interface (`SMTP_HOST=email-smtp.<region>.amazonaws.com`, port 587,
SMTP credentials) still works as well.

Whichever you choose, set `DELIVERY_RATE_PER_SECOND` within the provider's sending rate (SES shows
it under Account dashboard), and leave SES's sandbox before real sending.

## 2. Platform email address

Platform email comes from your own domain, so authenticate it with your provider as its
documentation describes (usually SPF and DKIM records it gives you), and publish DMARC:

```text
example.com.          TXT  "v=spf1 include:<provider's include> ~all"
_dmarc.example.com.   TXT  "v=DMARC1; p=none; rua=mailto:dmarc@example.com"
```

Move DMARC to `p=quarantine` and then `p=reject` once reports show only your own senders passing.

## 3. Sending domains (per organisation, in the app)

Each organisation verifies the domain it sends campaigns from, under **Deliverability → Sending
domains** (ADR-0011). Campaigns can send only from a verified domain (`SENDING_DOMAIN_POLICY=require`).

1. The organisation adds `news.acme.com`. Mailora generates a 2048-bit DKIM key for it (sealed with
   `DATA_ENCRYPTION_KEY`) and shows one record:

   ```text
   mailora-1a2b3c4d._domainkey.news.acme.com.  TXT  "v=DKIM1; k=rsa; p=MIIBIjANBgkq…"
   ```

   This record is both the DKIM key and the proof that they control the domain. Long values are
   split into several quoted strings by most DNS providers; that is fine.

2. They publish it and press **Check now**. Mailora looks it up (and again at least every 12 hours, and before each delivery run); once it
   matches, the domain is verified and campaigns from it are DKIM-signed with that key.
3. **SPF** is informational: Mailora counts DNS lookups (limit 10) and, if `SENDING_SPF_INCLUDE` is
   set, checks that the provider's include is present. With SES, DKIM alignment alone satisfies
   DMARC; for SPF alignment too, Mailora sets a custom MAIL FROM domain (below).
4. **DMARC** is looked up at `_dmarc.<domain>` and its parents. If there is none, Mailora suggests
   `v=DMARC1; p=none; adkim=r; aspf=r`.

With SES, the worker registers each verified domain as an SES identity using the domain's own key
(no SES records needed), and removes identities it created when a domain is deleted. It also sets
each identity's MAIL FROM domain to `bounce.<domain>` (ADR-0032): the domain page then shows a
recommended MX record (`feedback-smtp.<region>.amazonses.com`, priority 10) and TXT record
(`v=spf1 include:amazonses.com ~all`) for it. SES falls back to its own MAIL FROM until they are
found, so sending never waits for them. The worker's AWS identity needs `ses:SendEmail`,
`ses:SendRawEmail`, `ses:GetEmailIdentity`, `ses:CreateEmailIdentity`, `ses:DeleteEmailIdentity`,
`ses:PutEmailIdentityDkimSigningAttributes` and `ses:PutEmailIdentityMailFromAttributes`. A missing
permission for MAIL FROM leaves it unset and logs the error's name (`mailFromError`) with each
domain check.

At start the worker asks SES for each configuration set it is given (`SES_CONFIGURATION_SET` with
`DELIVERY_PROVIDER=ses`, `MAIL_SES_CONFIGURATION_SET` with `MAIL_TRANSPORT=ses`) and refuses to
start, naming it, if SES says it does not exist: a misspelt name would fail every send. Grant
`ses:GetConfigurationSet` on those sets; without it, or if SES cannot be reached, the worker logs
`could not check SES configuration set` with the error's name and starts anyway.

Gmail and Yahoo require bulk senders to authenticate (aligned SPF or DKIM), publish DMARC, offer
one-click unsubscribe and keep complaints under 0.3%. Mailora signs with the sending domain's DKIM
key and adds `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` to every
campaign email.

## 4. Provider events

Amazon SES (bounces, complaints, deliveries):

1. Create an SNS topic, and an SES configuration set whose event destination publishes Bounce,
   Complaint, Delivery and Reject to it. Set `SES_CONFIGURATION_SET` (worker).
2. Set `SES_SNS_TOPIC_ARNS` (API) to the topic's ARN and recreate the containers
   (`docker compose up -d api worker`).
3. Subscribe `https://mail.example.com/api/webhooks/ses` to the topic (protocol HTTPS). The API
   verifies the signature and confirms the subscription itself:

   ```bash
   docker compose logs api | grep -i "SNS subscription confirmed"
   ```

What happens: a hard bounce marks the address `bounced`, a complaint marks it `suppressed`;
neither is emailed again by any campaign. Unsubscribes (link or one-click) work the same way
without the provider.

Paystack: set the webhook URL to `https://mail.example.com/api/webhooks/paystack` in its dashboard.

Nginx passes these paths to the API unchanged; they are authorised by signatures and tokens, so do
not put authentication in front of `/api/webhooks/`, `/api/unsubscribe/` or `/api/t/` (tracking).

## 5. Outbound network from the worker

The worker connects to the SMTP relay or SES (443), and to customers' webhook URLs and automation
webhook steps (443 only; private and internal addresses are refused by Mailora). It resolves names
through Docker's DNS (checked: c-ares in the worker container resolves through `127.0.0.11`). Keep
outbound 443, 587/465 and DNS open.

## 6. Checking a send

```bash
# Platform email: the worker logs each one.
docker compose logs worker | grep '"platform email processed"' | tail -3
# Campaign delivery: per-campaign log in the app (Campaigns → a campaign → Delivery log).
```

In the received message's headers (most clients: "Show original"), look for
`dkim=pass header.d=<sending domain>`, `spf=pass`, and `dmarc=pass`.
