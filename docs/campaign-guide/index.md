# Campaign setup guide

From a new Mailora installation to a first campaign that reaches inboxes, and how to keep it that
way. Each step links to the detail.

```mermaid
flowchart LR
  A[1. Email provider<br/>operator] --> B[2. Sending domain<br/>DKIM, SPF, DMARC]
  B --> C[3. Audience<br/>and consent]
  C --> D[4. Design<br/>and test]
  D --> E[5. Schedule<br/>and send]
  E --> F[6. Monitor:<br/>bounces, complaints,<br/>unsubscribes]
  F --> G[7. Improve<br/>deliverability]
```

| Step | Who                         | Page                                                                 |
| ---- | --------------------------- | -------------------------------------------------------------------- |
| 1    | Whoever runs the server     | [Email provider set-up](./sending-setup.md)                          |
| 2    | Organisation owner or admin | [Sending domain: DKIM, SPF and DMARC](./sending-domain.md)           |
| 3    | Marketing manager and above | [Audience, imports and consent](./audience-and-consent.md)           |
| 4    | Designer, campaign manager  | [Designing and testing](./design-and-testing.md)                     |
| 5    | Campaign manager and above  | [Scheduling, sending and monitoring](./scheduling-and-monitoring.md) |
| 6    | Anyone who reads reports    | [Bounces and unsubscribes](./bounces-and-unsubscribes.md)            |
| 7    | Owner, marketing manager    | [Improving deliverability](./improving-deliverability.md)            |

## Before the first campaign: checklist

- [ ] The server sends platform email (you received the verification email when you signed up).
- [ ] Your sending domain shows **Verified** under **Deliverability → Sending domains**.
- [ ] Your domain publishes a DMARC record (start with `p=none`).
- [ ] Your audience contains only people who agreed to hear from you, with that consent recorded.
- [ ] The email has a working unsubscribe link and your postal address in the footer.
- [ ] A test email arrived, looked right on a phone, and its links work.
- [ ] Campaign checks show **Ready to send**.

## How Mailora protects your sending

These happen automatically; this guide explains what they mean for you.

- Campaigns send only from a domain you have verified, and every message is DKIM-signed.
- Unsubscribed, bounced and suppressed people are never sent campaigns, and each person is checked
  again just before their message goes out.
- Every campaign email carries one-click unsubscribe headers, as Gmail and Yahoo require of bulk
  senders.
- A campaign pauses itself if the email provider refuses the sender or reports an outage, instead
  of burning through your list.

The [user manual](../user-manual/index.md) covers every screen in more depth.
