# Audiences and contacts

A **contact** is one person, identified by their email address. An **audience** is a list they
subscribe to, such as "Newsletter". A contact can be in several audiences, with their own status in
each:

| Status                   | Meaning                                                 |
| ------------------------ | ------------------------------------------------------- |
| **Subscribed**           | Receives this audience's campaigns                      |
| **Pending confirmation** | Has not confirmed yet (double opt-in); receives nothing |
| **Unsubscribed**         | Asked to stop; your team cannot subscribe them again    |

The address itself can also be **Bounced** (it does not exist) or **Suppressed** (complained, or
stopped by your team). Such addresses receive nothing from any audience.

## Audiences

1. Go to **Audiences** and choose **New audience**.
2. Enter a name and an optional description (only your team sees it).
3. Tick **Ask new sign-ups to confirm by email (double opt-in)** to have people who join through a
   form confirm their address first. Recommended.
4. Choose **Create audience**.

The list shows how many people are subscribed, pending and unsubscribed in each.

![Audiences](../screenshots/contacts/audiences-desktop.png)

## Find contacts

**Contacts** lists everyone. Narrow it with **Search** (the start of an email address, its domain, a first name with the last name, or a last name: `ada`, `gmail`, `ada love` and `lovelace` all find ada@gmail.com, Ada Lovelace; text in the middle of a word does not match), **Audience**, **Status**,
**Tag** and **Segment**.

![The contacts list](../screenshots/contacts/contacts-desktop.png)

## Add a contact

1. Choose **Add contact**.
2. Enter the email address and, if you like, names, custom fields and tags.
3. Under **Audiences**, choose **Subscribed** or **Pending** for each audience they should join.
4. Tick **Confirm you have permission to email this person** when subscribing them, then choose **Add
   contact**.

![Adding a contact](../screenshots/contacts/new-contact.png)

To add many people at once, see [Imports and exports](./imports-and-exports.md).

## A contact's page

Open a contact to see and change their details, tags and audiences, and their **History**: every
subscription change, import, form sign-up, unsubscribe and bounce, with when and how it happened.
This is your record of consent. The newest 100 events show first; **Show earlier history** loads
older ones.

![A contact's page](../screenshots/contacts/contact-detail-desktop.png)

From here you can:

- **Add to audience**, or remove them from one;
- **Suppress**: stop all email to the address in every audience without deleting the contact (and
  remove the suppression later);
- **Delete permanently**: removes the contact, their subscriptions and history. Their address stays on
  the suppression list if it was suppressed, so a later import cannot bring it back. The same
  happens if a hard bounce or a spam complaint for an email sent before the deletion arrives
  afterwards: Mailora keeps a one-way hash of the address (never the address itself) so that it is
  not emailed again.

## Act on several contacts

Tick contacts in the list, then choose an **Action**: **Add tag**, **Remove tag**, **Subscribe to
audience**, **Unsubscribe from audience**, **Remove from audience**, **Suppress** or **Delete**.

![Bulk actions](../screenshots/contacts/bulk-actions.png)

## Fields and tags

**Contacts → Fields & tags** manages:

- **Custom fields**: extra information such as Company or Seats (text, number, date or yes/no). Each
  has a merge tag, such as `{{contact.company}}`, for personalising emails.
- **Tags**: labels such as "VIP" for grouping contacts.

![Fields and tags](../screenshots/contacts/fields-and-tags.png)

| Contacts on a phone                                                 | A contact on a phone                                                       |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| ![Contacts on a phone](../screenshots/contacts/contacts-mobile.png) | ![A contact on a phone](../screenshots/contacts/contact-detail-mobile.png) |
