# Email builder

The builder is where emails are designed: drag blocks onto the email, edit text in place, and
check how it looks on a desktop, a tablet and a phone. Mailora turns the design into email that
displays well in the common inboxes.

For a guided example, see [Design an email](../tutorials/design-an-email.md).

## Start an email

- **Email designs → New email design** starts from a blank email.
- **Templates → Use this template** starts from a ready-made or saved design (see
  [Templates](./templates-and-reusable-content.md)).
- A campaign's **Edit email** opens the builder for that campaign's own email.

![The email designs list](../screenshots/builder/designs-list.png)

## The builder

![The builder, with a button selected](../screenshots/builder/builder-editing.png)

- **Left: the library.** **Blocks** (Heading, Text, Image, Button, Divider, Spacer, Social links,
  Navigation, Video, HTML), **Sections** (ready-made parts such as a header or footer), **Layouts**
  (empty columns) and your **Saved sections**. Drag one onto the email, or click it to add it after
  the selected item.
- **Centre: the email.** Click to select; type straight into headings and text. The bar above a
  selected item moves it up or down, duplicates or deletes it.
- **Right: properties.** Settings for the selected item, such as a button's label, link, colours and
  spacing. With nothing selected it shows **Email settings**: width, backgrounds, fonts and colours
  for the whole email.

### Blocks and what they are for

| Block                   | Use it for                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Heading**             | Titles. One large heading per email; smaller ones for parts                                                |
| **Text**                | Paragraphs and lists, with bold, links and merge tags                                                      |
| **Image**               | A picture from your [library](./images.md). Give it alternative text, and a link if it should be clickable |
| **Button**              | The one thing you want people to do                                                                        |
| **Divider**, **Spacer** | A line, or empty room, between parts                                                                       |
| **Social links**        | Icons that link to your social media pages                                                                 |
| **Navigation**          | A row of text links, such as Shop, Blog and Contact                                                        |
| **Video**               | A picture that links to a video. Inboxes do not play videos inside an email                                |
| **HTML**                | Your own code, for something the other blocks cannot do. Mailora removes what is unsafe in email           |

Changes are saved automatically ("Saved" appears beside the name). **Undo** and **Redo** are at the
top (Ctrl+Z, Ctrl+Shift+Z; ⌘ on a Mac).

## Personalise with merge tags

In text, choose **Insert merge tag** to add a contact's details, such as `{{contact.first_name}}`.
Add a fallback for people without that detail: `{{contact.first_name|there}}` becomes "there". Your
custom fields are available as `{{contact.<key>}}`. Links can be merge tags too, such as
`{{unsubscribe_url}}`.

## Show a section to some contacts

A section can go only to contacts whose details match, for example a Pro offer only to contacts
whose **Plan** is "Pro". Everyone else gets the email without it.

1. Select the section and find **Show to** in its properties.
2. Choose **Only contacts who match**.
3. Choose a **Field** (email, first name, last name or one of your custom fields), a **Condition**
   (**is**, **is not**, **contains**, **does not contain**, **has a value**, **has no value**) and,
   where it needs one, a **Value**. Capital letters do not matter.
4. **Add a rule** for up to five; then choose whether a contact must match **All of these rules**
   or **Any of these rules**.

The sentence under the rules says who will see the section. On the email such sections are marked
**Shown to some contacts**. Choose **Everyone** to show it to all again.

![A section shown only to contacts on the Pro plan](../screenshots/guides/builder-5-show-to.png)

For a yes/no field, choose **Yes** or **No**. Type numbers as digits (`42`) and dates as
year-month-day (`2026-12-31`). Keep the unsubscribe link in a section everyone sees: if it is only
in sections shown to some contacts, the campaign cannot be sent. A **Show to** rule is not part of
a saved section; updating a section from its saved version keeps the rule you set here.

Mailora decides for each recipient as it sends. **Preview** shows every section; choose **Sections
→ As a contact with…** and type values to see the email as such a contact would. Test emails show
every section. A rule without its value, or on a field that does not exist, is listed in
**Issues** and stops the campaign being sent; a field cannot be deleted while a campaign being
sent or a live automation uses it in a rule. The **HTML file** export keeps every section.

## Check before sending

**Issues** lists problems that would stop a campaign being sent or hurt how it displays: a missing
unsubscribe link, an empty block or button, a link that is not a valid web address, an unknown
merge tag, text that is hard to read on its background, missing preview text, a **Show to** rule
that cannot work. Choose an issue to
select the item it is about.

![The builder's issues](../screenshots/builder/builder-issues.png)

**Preview** shows the email as it will be sent, filled in with sample contact details, on
**Desktop**, **Tablet** or **Mobile**, and as **Plain text** (the version for inboxes that do not
show HTML).

![The preview on a computer](../screenshots/guides/builder-6-preview.png)

| Preview on a phone                                                       | The sent email on a phone                                                  |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| ![Preview on a phone](../screenshots/builder/builder-preview-mobile.png) | ![A received email on a phone](../screenshots/email/newsletter-mobile.png) |

**Send test** emails the design to members of your organisation, so you can see it in a real inbox
([test emails](./test-emails-and-scheduling.md#send-a-test)).

The same email in an inbox on a computer:

![The received email on a computer](../screenshots/email/newsletter-desktop.png)

## History

**History** lists earlier versions. Mailora keeps a snapshot at most every 10 minutes while you edit
(the newest 25), and versions you name (up to 25 per design, kept until you delete them). **Replace
the current design** restores one; the design as it was is kept first, so a restore can be undone.

![Version history](../screenshots/templates/builder-history.png)

## Other actions

**More actions** (**⋯**) has **Save as template**; on a template it also has **Template details**
and **Create an email from this template**. Rename an email by editing its name at the top.
**Export** downloads an **HTML file**
(merge tags kept), a **Plain-text file** or the **Design file (JSON)**.

![The export menu](../screenshots/guides/builder-7-export.png)

An email that belongs to a campaign that is scheduled or sent, or to a published automation step,
opens read-only.
