# Audience, imports and consent

Send only to people who asked to hear from you. It is the law in most places (POPIA in South Africa,
GDPR, CAN-SPAM, CASL), and it is the single biggest factor in reaching the inbox: mail nobody
expected gets marked as spam, and complaints quickly damage your domain's reputation.

## Audiences and statuses

An **audience** is a list people subscribe to, such as "Newsletter" or "Customers". Each contact has
their own status in every audience:

| Status                   | Gets campaigns? | Means                                                    |
| ------------------------ | --------------- | -------------------------------------------------------- |
| **Subscribed**           | Yes             | Agreed to receive this audience's email                  |
| **Pending confirmation** | No              | Signed up, but has not yet clicked the confirmation link |
| **Unsubscribed**         | No              | Asked to stop. Your team cannot subscribe them again     |

Separately, the **address** itself can be **bounced** (it does not exist) or **suppressed** (they
complained, or your team stopped all email to it). Neither receives anything from any audience.

## 1. Create an audience

1. Go to **Audiences** and choose **New audience**.
2. Give it a name people would recognise, and a description for your team.
3. Tick **Ask new sign-ups to confirm by email (double opt-in)** if people will join through a form.
   This is recommended: it proves the address belongs to the person and keeps typos and bots out.
4. Choose **Create audience**.

## 2. Bring your subscribers in

**Import a CSV file** (Contacts → **Import**):

1. Export your list from your old system or spreadsheet as CSV ("Download as CSV" in Excel or Google
   Sheets). One row per person, with a header row.
2. Drop the file on the page. Up to 20 MB and 100,000 rows per file by default.
3. **Match columns:** tell Mailora which column is the email address, first name, last name or one
   of your custom fields; choose **Don't import** for anything else.
4. **Options:** choose the audience, and the status for people new to it:
   - **Subscribed** only if everyone in the file agreed to receive your email. You must tick
     **I confirm everyone in this file agreed to receive email from us.**, which is recorded.
   - **Pending confirmation** if you are not sure. They will not receive campaigns until they
     subscribe themselves, for example through a form.
5. Check the preview and import. The import runs in the background; its page shows how many were
   added, updated, skipped as duplicates or could not be imported, and why.

People already in the audience keep their status, and **anyone who unsubscribed stays
unsubscribed**: an import can never re-subscribe them. Imports never start automations unless an
automation is set to include them.

![Matching the columns of an imported file](../screenshots/contacts/import-mapping-desktop.png)

**Collect new subscribers with a form** (**Forms**): embed it on your website or share its landing
page. With double opt-in, each person gets a confirmation email and becomes subscribed when they
click it. The form's **Consent notice** is shown above the button and kept with each subscription as
the record of what they agreed to.

**Add one person** (**Contacts → Add contact**): you must confirm you have their permission.

## 3. Consent records

Every subscription change is kept in the contact's **History**: when, how (form, import, by hand,
API, unsubscribe link, automation), by whom, and for forms the consent notice they saw. Open a contact
to see it. Use it to answer "why am I getting this?" and data-protection requests.

## What not to import

- Bought, rented or scraped lists. They contain spam traps and people who never heard of you, and
  are the fastest way to get your domain blocked.
- Addresses that bounced or unsubscribed in your previous system. Import them, if at all, to a
  separate audience you never send to, or suppress them (Contact → **Suppress**).
- Very old lists (no contact in over a year or two). Ask them to re-confirm first, with a form and
  double opt-in.

## Segments

To send to part of an audience (for example "contacts tagged `customer` whose Province field is
Gauteng"), using contact fields, tags, audiences, email status and when the contact was added,
create a **segment** (Segments → New segment) and choose it when you set up the campaign. Segments
are evaluated when the campaign is sent, so they are always current.
