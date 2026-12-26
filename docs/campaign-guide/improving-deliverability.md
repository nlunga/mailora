# Improving deliverability

Deliverability is whether your email reaches the inbox rather than the spam folder. Mailbox
providers judge it mostly by your domain's **reputation**: how recipients react to your email over
time. Mailora takes care of the technical part; the rest is about sending wanted email.

## The technical part (done once)

- [ ] Sending domain **Verified** (DKIM) under **Deliverability**.
- [ ] A DMARC record, moving from `p=none` towards `p=quarantine` once reports are clean.
- [ ] SPF correct, with one record and fewer than 10 lookups (Mailora checks this).
- [ ] With Amazon SES: bounce and complaint reporting connected (your operator does this).

One-click unsubscribe, DKIM signing and list hygiene after bounces and complaints are automatic.

## Warm up a new domain

A domain that has never sent in volume has no reputation. Start small and grow:

| Week | Send to                                                                           |
| ---- | --------------------------------------------------------------------------------- |
| 1    | Your most engaged people only: recent sign-ups and customers, a few hundred a day |
| 2    | Roughly double, still the most engaged first                                      |
| 3–4  | Keep doubling while bounce and complaint rates stay low                           |

Segments help: for example contacts added in the last 90 days, or a tag for recent customers. If
rates rise, hold the volume until they settle.

## Keep the list healthy

- **Use double opt-in** on forms, so every address is real and wanted.
- **Never buy or rent lists.**
- **Re-confirm or remove people who never engage.** Very old addresses turn into spam traps.
- **Make unsubscribing easy.** Someone who cannot find the link presses "Report spam" instead.

## Send email people want

- Send what people signed up for, at the frequency they expect, from a name they recognise.
- Keep the sender name and address the same from one campaign to the next.
- Honest subject lines; avoid ALL CAPS and lots of exclamation marks.
- Real text, not a single image; a plain-text version is created for you.

## Read the signals

Check **Deliverability** after each campaign:

| Signal                            | Likely cause                                     | What to do                                                                                  |
| --------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Hard bounces from 2%              | Old or imported addresses                        | Stop sending to that source; re-confirm the list                                            |
| Complaints from 0.1%              | Unexpected email, or too often                   | Check where those contacts came from; reduce frequency; make the unsubscribe link prominent |
| Opens falling across campaigns    | Landing in spam, or fatigue                      | Send to engaged contacts only for a while; check headers in a test mailbox                  |
| Campaign **Paused automatically** | The provider refused the sender or had an outage | Read the reason; fix the domain or provider account; then **Resume**                        |

Free tools from the mailbox providers show your reputation with them: Google Postmaster Tools and
Microsoft SNDS. Register your sending domain with them once you send regularly.
