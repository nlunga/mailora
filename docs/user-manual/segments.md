# Segments

A **segment** is a saved filter over your contacts, such as "VIP subscribers" or "added in the last
30 days". It is evaluated each time it is used, so it is always up to date. Use segments to send a
campaign to part of an audience, to leave people out of one, or to check a condition in an
automation.

Use a segment for what is true **now** and changes by itself (_at least five orders_). Use a
[tag](./audiences-and-contacts.md#fields-and-tags) for something you decide yourself (_VIP_, _met at the
trade show_). A segment can check tags too.

## Create a segment

1. Go to **Segments** and choose **New segment**.
2. Enter a name and an optional description.
3. Under **Conditions**, choose whether contacts must match **all** or **any** of the groups, then add
   conditions to each group. Each group can itself require all or any of its conditions.
4. The **Preview** counts the matching contacts and lists the newest matches as you go.
5. Choose **Save segment**.

![The segment editor](../screenshots/segments/segment-editor-desktop.png)

### All or any?

- **All** narrows: _in Newsletter_ **and** _in Durban_ gives fewer people.
- **Any** widens: _in Durban_ **or** _in Cape Town_ gives more.

Groups let you combine them. "Subscribed to Newsletter, and in Durban or Cape Town" is two groups that must
**all** match: the first with the audience, the second with **any** of the two cities.

![A segment with one number condition](../screenshots/guides/import-5-segment.png)

If the preview says 0, remove conditions one at a time to see which one excludes everybody. Text
comparisons ignore capital letters, but _Durban_ and _Durban North_ are different for **is**; use **contains**
for both.

## Conditions

| Condition                    | Examples                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Email, first name, last name | contains, is, starts with, ends with, is blank                                                                  |
| Custom field                 | text as above; numbers (equals, is more than, is at most…); dates (is before, is after, is on); yes/no          |
| Audience                     | is in Newsletter (with any status, or only Subscribed, Pending, Unsubscribed, Bounced or Suppressed), is not in |
| Tag                          | has VIP, does not have                                                                                          |
| Email status                 | is Active, Bounced or Suppressed                                                                                |
| Date added                   | is in the last 30 days, is more than 90 days ago, before, after                                                 |

Limits: 5 groups, 10 conditions in a group and 20 in all; 100 segments per organisation.

## Use a segment

- **Campaigns:** choose it as **Segment (optional)** to narrow the audience, or under **Leave out
  segments** to exclude its contacts. A segment never adds people who are not subscribed to the
  campaign's audience.
- **Contacts:** filter the list by segment, then export or act on the matches.
- **Automations:** a condition step can check whether a contact matches a segment rule.

The **Segments** list shows each segment's count from when it was last counted; choose the count to
count again.

![The segments list](../screenshots/segments/segments-desktop.png)

| On a phone                                                                          |
| ----------------------------------------------------------------------------------- |
| ![The segment editor on a phone](../screenshots/segments/segment-editor-mobile.png) |
