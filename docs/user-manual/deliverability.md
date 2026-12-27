# Deliverability

**Deliverability** brings together your sending domains and the signals mailbox providers send back:
bounces, complaints and unsubscribes. For the full walk-through, see the campaign guide's
[sending domain](../campaign-guide/sending-domain.md),
[bounces and unsubscribes](../campaign-guide/bounces-and-unsubscribes.md) and
[improving deliverability](../campaign-guide/improving-deliverability.md) pages.

![The deliverability page](../screenshots/deliverability/deliverability-overview.png)

## Sending domains

_Administrators and owners add and manage domains; others can view them._

Campaigns send from an address at a verified domain (or one of its subdomains), signed with DKIM so
receivers can tell the mail is really yours.

1. Under **Sending domains**, enter your **Domain** (for example `example.com`) and choose **Add
   domain**.
2. Open the domain. It lists the DNS records to publish at your DNS host: the DKIM record (required),
   the recommended DMARC record, and an SPF record when the server's email provider needs one.
   With Amazon SES there are two more, recommended: an **MX** and a **TXT** record for
   `bounce.<your domain>` (**MAIL FROM**). They put your own domain in your emails' return address,
   so the SPF check matches your domain too. Each shows **Published** once found. Until both are,
   your emails still send, with the provider's own return address. If your DNS host has a
   **Priority** field, put the priority shown there and only the host in the value.
3. Publish them, then choose **Check now**. DNS changes can take from a few minutes to a few hours.

If your DMARC record asks for **strict alignment** (`adkim=s`), Mailora says so on the domain page,
and that domain then signs only mail sent from its own exact domain: to send from a subdomain such
as `news.example.com`, add and verify that subdomain too.

![A domain and its DNS records](../screenshots/deliverability/domain-records.png)

Mailora also checks domains itself: new ones hourly, verified ones twice a day. If the DKIM record later disappears, campaigns from that domain
pause until it is fixed, and a warning appears here.

## The figures

- **Last 30 days**: emails sent, **Hard bounce rate**, **Spam complaint rate** and unsubscribes, with
  emails sent per day. Rates show once 100 emails have been sent, so a handful of sends cannot
  look alarming.
- **Warnings** at the top when a rate is too high (bounces above 2%, complaints above 0.1%), when a
  campaign was paused automatically, or when a domain needs attention.
- **Not sent**: recipients of recent campaigns who did not get the email, and why.
- **Suppression**: how many contacts are marked bounced or suppressed. Mailora never emails them
  again.
- **Soft bounces**: a soft bounce is a temporary refusal, such as a full mailbox. Choose after how
  many in a row an address is treated as bounced (2 to 10, or **Never**; 3 to start with). A refusal
  of the email itself (its content, an attachment or its size) does not count. An
  email delivered to the address starts the count again, as does setting the address active again
  or changing it. Only people who manage deliverability can change this. A contact's page says
  when its last emails bounced temporarily.
- **Sending**: emails in the last 24 hours, the daily average over the 29 days before that, and the
  server's sending speed.
