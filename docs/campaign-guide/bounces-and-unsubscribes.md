# Bounces and unsubscribes

Mailora handles both automatically. This page explains what happens, so you can read the figures
and answer people who ask.

## Unsubscribes

Every campaign email has two ways out:

- **The unsubscribe link** in the footer opens a page that asks the person to confirm. (Security
  scanners open links in emails; asking first stops them unsubscribing people by accident.)
- **One-click unsubscribe** in the mail app itself (Gmail's and Apple Mail's "Unsubscribe" next to the
  sender). Mailora supports the standard that Gmail and Yahoo require of bulk senders.

Either way, the person is unsubscribed from the campaign's audience at once, the change is recorded
in their **History** with the source **unsubscribe link**, and the campaign's report counts it. From
then on:

- no campaign or automation sends to them from that audience;
- nobody on your team can subscribe them to it again, and an import cannot either; they can
  re-subscribe themselves, for example through a form.

They stay subscribed to your other audiences. To stop all email to someone (for example after a
request by phone), open the contact and choose **Suppress**.

## Bounces

A bounce is a message the recipient's mail server refused.

| Kind                              | Example                   | What Mailora does                                                          |
| --------------------------------- | ------------------------- | -------------------------------------------------------------------------- |
| **Hard** (address does not exist) | Typo, closed account      | Marks the address **bounced**; it receives nothing again from any audience |
| **Soft** (temporary)              | Mailbox full, server busy | Records it; the address stays active                                       |

Bounces are reported back automatically with Amazon SES. A hard bounce or a spam complaint can
arrive after you have deleted the contact or changed its address: Mailora then still puts the
address that was emailed on your suppression list (as a one-way hash, never the address itself),
and if a contact has that address now, it is marked too. A contact that moved to a new address keeps
it. Either way the address cannot be emailed again by mistake, for example after an import.

With an SMTP relay, bounces reach Mailora only if your administrator has set up a bounce mailbox
([Sending setup](./sending-setup.md)). Mailora then reads the bounce reports every few minutes and
handles them as above. Without one, the relay handles bounces and keeps its own suppression list:
check its dashboard, and suppress bad addresses in Mailora by hand.

Messages the provider itself refused (shown as **Not sent** with the reason) are not bounces and do
not mark the address.

## Complaints

When someone marks your email as spam, their mail provider tells Amazon SES, and Mailora marks the
address **suppressed**: nothing is sent to it again. Complaints are the most damaging signal for your
reputation; see [Improving deliverability](./improving-deliverability.md).

## Where to see them

| Where                            | Shows                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Campaign report                  | This campaign's bounces, complaints and unsubscribes, per person                                       |
| **Deliverability**               | The last 30 days' hard bounce and complaint rates, and totals of contacts marked bounced or suppressed |
| A contact's page and **History** | Their status in each audience, and every change with its source                                        |
| Contacts list                    | Filter by status to find bounced or suppressed addresses                                               |

## Rates to watch

| Rate (last 30 days) | Fine       | Mailora warns | Too high  |
| ------------------- | ---------- | ------------- | --------- |
| Hard bounces        | under 2%   | from 2%       | from 5%   |
| Spam complaints     | under 0.1% | from 0.1%     | from 0.3% |

Gmail and Yahoo expect complaints to stay below 0.3%, and ideally below 0.1%.
