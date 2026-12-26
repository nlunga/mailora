# Imports and exports

## Import contacts from a CSV file

_Marketing managers, administrators and owners._

1. Save your list as CSV (in Excel or Google Sheets: **Download as CSV**), with a header row and one
   person per row. Up to 20 MB and 100,000 rows per file, unless your server sets other limits.
2. Go to **Contacts → Import** and drop the file on the page (or choose it).
3. **Match columns**: for each column, choose what it holds: **Email address**, **First name**, **Last
   name**, one of your custom fields, or **Don't import**. Mailora guesses from the headers; check its
   guesses against the preview values.
4. **Options**:
   - **Add to audience**: the audience to add people to, or **Don't add to an audience**.
   - **Status for people new to this audience**: **Subscribed** only if everyone in the file agreed to
     hear from you (tick **I confirm everyone in this file agreed to receive email from us.**);
     otherwise **Pending confirmation**.
   - **Tag everyone in this file**, if you like.
5. Check the **Preview** and choose **Import … rows**.

![Matching the columns of an import](../screenshots/contacts/import-mapping-desktop.png)

The import runs in the background; you can leave the page. When it finishes, it shows how many
contacts were **Added**, **Updated**, **Already up to date**, **Skipped (duplicates)** and **Could not
import**, with the reason for each row that failed (for example an invalid address or a number in the
wrong format). **Stop import** stops one that is still running.

![A finished import](../screenshots/contacts/import-result.png)

What an import never does:

- re-subscribe someone who unsubscribed from that audience (they stay unsubscribed);
- change the status of people already in the audience;
- start automations (unless an automation's trigger is set to include imports).

**Contacts → Import** also lists earlier imports with their results.

![Earlier imports](../screenshots/contacts/imports-desktop.png)

| On a phone                                                                        |
| --------------------------------------------------------------------------------- |
| ![Matching columns on a phone](../screenshots/contacts/import-mapping-mobile.png) |

## Export contacts

_Analysts, marketing managers, administrators and owners._

1. In **Contacts**, filter the list to the people you want (search, audience, status, tag or segment).
2. Choose **Export**. You get a CSV file of the contacts matching the filters, with their fields,
   tags and statuses.

Exports contain personal data: store them securely and delete them when done. Each export is
recorded in the organisation's audit log.
