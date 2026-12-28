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

### Using your own domain in links

Tracked links normally show Mailora's address. To show your own:

1. Open a verified domain and, under **Tracking domain**, keep `click` or type another name, then
   choose **Set up**.
2. Publish the **CNAME** record that appears with the others. If your DNS host offers to proxy the
   record, turn that off.
3. Wait for **In use**. Mailora looks for the record every hour and then sets up a secure
   certificate. Until then your emails go out as usual, with Mailora's address in the links.

Unsubscribe links always use Mailora's address. Keep the CNAME record for as long as people may open
emails you have already sent, even after you choose **Stop using this domain**: links in those emails
need it.

![A domain with a tracking domain waiting for its DNS record](../screenshots/guides/tracking-domain.png)

### Rotating a DKIM key

You can replace the key that signs a verified domain's emails, for example once a year or if you
think it was exposed. Campaigns keep sending while you publish the new record.

1. Open the domain and, under **DKIM key**, choose **Rotate DKIM key**, then **Create a new key?**
   to confirm.
2. A **New DKIM key** record appears with the others. Publish it at your DNS host **beside** the
   current DKIM record: do not replace that one.
3. Mailora switches to the new key once it finds the record: it looks every hour during the first
   week of a rotation, or straight away when you choose **Check now**. Until then your emails are
   signed with the current key. If the record is found but the switch fails, the page says so and
   Mailora tries again at the next check.
4. After the switch, keep the old record for a week: emails sent before it may still be checked
   against it. The domain page tells you when it can be removed. **If the old key was exposed**,
   remove its record as soon as the switch is done instead: until you do, whoever has the key can
   sign mail as your domain.

To stop before the new record is found, choose **Cancel rotation**: the new key is discarded, and
you can remove its record if you published it. Once the record is found a rotation can no longer
be cancelled. A new rotation can be started a week after the last switch, once the old record can
go.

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
