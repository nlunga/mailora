# Import contacts and find the right ones

You will bring a list from a spreadsheet into Mailora, fix the rows that failed, and make a segment
that always holds your best customers.

**You need:** a list saved as CSV, and the role of marketing manager, administrator or owner.

## 1. Prepare the file

One person per row, with a first row that names the columns:

```csv
Email,First name,Last name,City,Orders
amara@shop.example,Amara,Okafor,Lagos,12
liam@shop.example,Liam,Chen,London,3
```

- In Excel, Numbers or Google Sheets, save or download the sheet **as CSV**.
- Write dates as `2026-12-31` and numbers without spaces or commas (`1200`, not `1 200`).
- Remove anyone who asked not to be emailed. Mailora protects people who unsubscribed **in Mailora**,
  but it cannot know about an earlier system.

## 2. Make fields for extra details

Mailora knows email address, first name and last name. Anything else, such as _City_ or _Orders_, is a
**custom field**. Make these first, so that the columns can be matched.

1. Go to **Contacts → Fields & tags**.
2. Type a **Field name**. The **Key** fills in by itself: it is what you type in an email to use the
   value, such as `{{contact.city}}`.
3. Choose the **Type**, then **Add field**.

![Adding a custom field](../screenshots/guides/import-1-field.png)

> [!TIP]
> Choose the type with care: it cannot be changed later. A number field can answer "more than 5
> orders"; a text field cannot. Use text for things that only look like numbers, such as phone
> numbers and postcodes, or their leading zeros are lost.

## 3. Upload the file

Go to **Contacts → Import** and drop the file on the page. Nothing is imported yet.

![The import page](../screenshots/guides/import-2-upload.png)

## 4. Match the columns

Mailora guesses what each column holds and shows some of its values underneath. Correct any wrong
guess; choose **Don't import** for columns you do not need.

![Matching columns and choosing options](../screenshots/guides/import-3-match.png)

Then set the options:

- **Add to audience:** where these people should be subscribed.
- **Status for people new to this audience:**
  - **Subscribed** if they agreed to hear from you. You are asked to confirm that.
  - **Pending confirmation** if you are not sure. They receive nothing.
- **Tag everyone in this file:** a tag such as _Shop customer_ lets you find this group later. It is the
  easiest way to look back at an import, so it is worth doing.
- **Update names and custom fields:** tick it when the file is newer than what Mailora has. An empty
  cell never clears a value.

Look at the **Preview**, then choose **Import … rows**.

## 5. Fix the rows that failed

The import runs in the background; you can leave the page. At the end you see what happened to every
row.

![A finished import, with the problem rows outlined](../screenshots/guides/import-4-result.png)

**Download … problem rows** gives you a CSV file with only the failed rows and the reason for each. Here
one row had the word _ten_ in a number field, and one was not an email address. Correct them in that
file and import it: people already in Mailora are not added twice.

## 6. Make a segment

A **segment** is a saved question about your contacts. Mailora answers it again each time you use it, so
the segment is never out of date.

1. Go to **Segments** and choose **New segment**.
2. Name it, for example _Loyal customers_.
3. Choose what to check, how to compare it, and a value: **Orders**, **is at least**, **5**.
4. The **Preview** counts the matches as you type.
5. Choose **Save segment**.

![A segment of customers with at least five orders](../screenshots/guides/import-5-segment.png)

**Add condition** narrows it further. For example, _Orders is at least 5_ **and** _is in Newsletter:
Subscribed_. Other segments worth having:

| Segment          | Conditions                        | Use it to                         |
| ---------------- | --------------------------------- | --------------------------------- |
| New this month   | Date added is in the last 30 days | Introduce yourself                |
| One order so far | Orders is 1                       | Encourage a second order          |
| Local customers  | City is _Durban_                  | Invite people to an event         |
| Never confirmed  | is in Newsletter: Pending         | See who did not finish signing up |

## 7. Use it, or take it with you

**View contacts** shows the people in the segment. From there, tick contacts to tag them together, or
choose **Export** for a CSV file.

![Contacts in the segment, with Export outlined](../screenshots/guides/import-6-export.png)

The file is made in the background and waits for you under **Exports** for 7 days.

![A finished export](../screenshots/guides/exports.png)

To email a segment, choose it as **Segment (optional)** in a campaign. It can only narrow the audience:
people who are not subscribed never receive the campaign, whatever the segment says.

## Next

- [Send your first campaign](./first-campaign.md)
- Reference: [Imports and exports](../user-manual/imports-and-exports.md) ·
  [Segments](../user-manual/segments.md)
