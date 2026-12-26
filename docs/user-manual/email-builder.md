# Email builder

The builder is where emails are designed: drag blocks onto the email, edit text in place, and
check how it looks on a desktop, a tablet and a phone. Mailora turns the design into email that
displays well in the common inboxes.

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

Changes are saved automatically ("Saved" appears beside the name). **Undo** and **Redo** are at the
top (Ctrl+Z, Ctrl+Shift+Z; ⌘ on a Mac).

## Personalise with merge tags

In text, choose **Insert merge tag** to add a contact's details, such as `{{contact.first_name}}`.
Add a fallback for people without that detail: `{{contact.first_name|there}}` becomes "there". Your
custom fields are available as `{{contact.<key>}}`. Links can be merge tags too, such as
`{{unsubscribe_url}}`.

## Check before sending

**Issues** lists problems that would stop a campaign being sent or hurt how it displays: a missing
unsubscribe link, an empty block or button, a link that is not a valid web address, an unknown
merge tag, text that is hard to read on its background, missing preview text. Choose an issue to
select the item it is about.

![The builder's issues](../screenshots/builder/builder-issues.png)

**Preview** shows the email as it will be sent, filled in with sample contact details, on
**Desktop**, **Tablet** or **Mobile**, and as **Plain text** (the version for inboxes that do not
show HTML).

| Preview on a phone                                                       | The sent email on a phone                                                  |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| ![Preview on a phone](../screenshots/builder/builder-preview-mobile.png) | ![A received email on a phone](../screenshots/email/newsletter-mobile.png) |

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

An email that belongs to a campaign that is scheduled or sent, or to a published automation step,
opens read-only.
