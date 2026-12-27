# Scheduling, sending and monitoring

## 1. Choose when to send

Under **When to send**, choose **Send now**, or **Schedule** and a **Send at** time (up to a year
ahead, in your browser's time zone). Then choose **Send campaign…** or **Schedule campaign…**.

The confirmation dialog shows how many people will receive it: tick **Yes, send to … people** to
confirm. Mailora counts again when you confirm; if the number changed in the meantime (someone
unsubscribed, an import finished), it shows the new number and asks again.

Good times depend on your audience; for most, a weekday morning in their time zone works well. Send
regularly rather than in rare large bursts: mailbox providers trust a steady pattern.

## 2. What happens next

```mermaid
stateDiagram-v2
  direction LR
  Draft --> Scheduled: Schedule
  Scheduled --> Draft: Unschedule
  Scheduled --> Queued: at the send time
  Queued --> Sending
  Sending --> Paused: Pause, or a provider problem
  Paused --> Sending: Resume
  Sending --> Completed
```

- **Scheduled:** nothing has been sent. **Unschedule** returns it to a draft so you can edit it.
- **Queued:** at the send time Mailora checks everything again and fixes the list of recipients.
- **Sending:** messages go out at the server's sending rate. Each person is checked once more just
  before their message: anyone who unsubscribed, bounced or was suppressed since is skipped.
- **Paused:** you chose **Pause**, or Mailora paused it because the provider refused the sender,
  reported an outage, or your plan's monthly allowance ran out. The reason is shown. **Resume**
  continues with the people not yet sent.
- **Cancel campaign** stops it for good; people already sent keep their email.
- **Duplicate to try again** copies a cancelled or failed campaign into a new draft.

Once scheduled, the email can no longer be edited, so a late change cannot reach some recipients and
not others.

## 3. Monitor delivery

The campaign page's **Delivery** section shows progress while it sends: sent, waiting, skipped and
not sent, with the reason for each person. Watch the first few minutes of a large campaign. If the
campaign pauses with a provider reason, fix the cause (often the sending domain or the provider
account) before resuming.

## 4. Read the report

![A campaign report](../screenshots/campaigns/campaign-report.png)

| Figure                                        | Meaning                                                                                      |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Sent**                                      | Accepted by the email provider                                                               |
| **Delivered**                                 | Accepted by the recipient's mail server (Amazon SES only; an SMTP relay does not report it)  |
| **Opened (estimated)**                        | People who opened, excluding security scanners and Apple's privacy proxy, ÷ (sent − bounced) |
| **Clicked (estimated)**                       | People who clicked a link ÷ (sent − bounced)                                                 |
| **Bounced**, **Complaints**, **Unsubscribed** | ÷ sent                                                                                       |
| **Links**                                     | Clicks per link                                                                              |
| **Mail apps**, **Devices**                    | What people read it on                                                                       |
| **Countries**                                 | Where people's connections came from (when the server has a country database)                |
| **Revenue from orders**                       | Orders from your shop attributed to this campaign (when connected through the API)           |

Open rates are estimates: Apple Mail loads images for privacy whether or not the email is read, and
many people block images. Treat clicks as the more reliable measure. Mailora does not record
recipients' IP addresses; it keeps only the country of a person's open or click, when your server
has a country database (IP geolocation by [DB-IP](https://db-ip.com)).

**Reports** (in the menu) compares campaigns over a period.
