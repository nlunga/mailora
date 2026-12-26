# Sending domain: DKIM, SPF and DMARC

Mailbox providers decide whether to trust an email largely by checking that the domain in the
**From** address authorised it. Mailora sends campaigns only from a domain your organisation has
verified. You need to be an owner or administrator, and able to add DNS records for the domain.

## Choose the domain

Use a domain you own, not a free-mail address: a campaign "from" `@gmail.com` fails those checks and
Mailora will not send it. Many senders use a subdomain for marketing, such as `news.example.com`,
which keeps its reputation separate from staff email. A verified domain also covers its subdomains.

## 1. Add the domain

1. Go to **Deliverability**.
2. Under **Sending domains**, type the domain (for example `example.com`) and choose **Add domain**.
3. Open the domain. Mailora shows the DNS records to publish, each marked **Needed** or
   **Recommended**.

![The deliverability page with a verified sending domain that still lacks a DMARC record](../screenshots/deliverability/deliverability-overview.png)

## 2. Publish the DKIM record (needed)

DKIM is a digital signature on every message. Mailora created a key for your domain; the record
publishes its public half. It looks like this:

| Type | Name (host)                               | Value                                   |
| ---- | ----------------------------------------- | --------------------------------------- |
| TXT  | `mailora-1a2b3c4d._domainkey.example.com` | `v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w…` |

- Copy the name and value exactly from the domain's page; the selector (`mailora-…`) is unique to
  your domain.
- Some DNS providers add the domain to the name automatically: then enter only
  `mailora-1a2b3c4d._domainkey`.
- The value is long. Providers that limit a string to 255 characters split it into several quoted
  parts; that is fine.

This one record is both the signing key and the proof that you control the domain.

## 3. Check

Choose **Check now**. DNS changes can take from a few minutes to a few hours to appear. When the
record matches, the domain shows **Verified: campaigns can send from this domain and its
subdomains.** Mailora keeps checking: if the record disappears later, campaigns from the domain
pause rather than send unsigned.

![A newly added domain: the DKIM record still to publish, and the recommended DMARC record](../screenshots/deliverability/domain-records.png)

## 4. SPF (recommended)

SPF lists the servers allowed to send for your domain. Mailora checks your SPF record and warns
about common mistakes (more than 10 DNS lookups, two SPF records, `+all`). If your server operator
asks for a particular include, the page names it:

```text
example.com.  TXT  "v=spf1 include:_spf.your-provider.example ~all"
```

A domain has **one** SPF record: add the include to your existing record rather than creating a
second one. With DKIM in place, SPF is not required for DMARC to pass.

## 5. DMARC (recommended, and expected by Gmail and Yahoo)

DMARC tells mailbox providers what to do with mail that fails authentication, and sends you reports.
Start by only monitoring:

```text
_dmarc.example.com.  TXT  "v=DMARC1; p=none; adkim=r; aspf=r; rua=mailto:dmarc@example.com"
```

After a few weeks of reports showing that only your own senders pass, move to `p=quarantine` and then
`p=reject`. Mailora finds a DMARC record on a parent domain too, so `news.example.com` is covered by
`example.com`'s record.

## Troubleshooting

| What you see                                                   | What to do                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **DKIM record not found**                                      | The record is not published yet, or under the wrong name (check for the domain added twice) |
| **DKIM record does not match**                                 | The value differs: copy it again, without extra spaces or quotes                            |
| **Waiting for provider** (SES)                                 | Amazon SES is verifying the same record; usually minutes                                    |
| "Another Mailora organisation already sends from this domain." | Another organisation on this server has verified it; contact your operator                  |
| Verified, but mail goes to spam                                | See [Improving deliverability](./improving-deliverability.md)                               |
