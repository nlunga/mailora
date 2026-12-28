# Design an email

You will design a newsletter from a blank page: a heading, a picture from your library, a button, and a
part that only some people see.

**You need:** any role that can edit emails (all but analyst and read-only). The builder also works on
a phone, but dragging needs a computer.

## 1. Put your pictures in the library

Go to **Images** and choose **Upload images**, or drop files on the page. Mailora makes them the right
size for email and keeps them at a permanent address, so you never need to host pictures elsewhere.

![The image library](../screenshots/guides/images-library.png)

Open each picture and write its **Default alt text**: one sentence that says what it shows. Screen
readers read it out, and it appears in place of the picture when an inbox blocks images.

![A picture's name and alt text](../screenshots/guides/images-details.png)

## 2. Start an email

Go to **Email designs** and choose **New email design**. (To start from a finished design instead, look in
**Templates**: **Preview** shows each one on a computer and a phone.)

![A new email in the builder](../screenshots/guides/builder-1-blank.png)

The screen has three parts:

| Part       | What it is for                                                                       |
| ---------- | ------------------------------------------------------------------------------------ |
| **Left**   | What you can add: single **Blocks**, ready-made **Sections**, and empty **Layouts**  |
| **Middle** | The email. Click something to select it; click text to type                          |
| **Right**  | Settings of whatever is selected. With nothing selected, settings of the whole email |

An email is made of **sections**, stacked from top to bottom. A section holds one or more columns, and
columns hold blocks. The line at the top of the right panel, **Email / Section / Column**, shows where
you are and lets you select what is around a block.

Type a name for the email at the top. It is only for your team.

## 3. Write the heading and add a picture

1. Click the heading and type your own.
2. With the heading still selected, choose **Image** on the left. It is added underneath. You can also
   drag it to an exact place.
3. On the right, choose **Choose from library**.

![Adding an image block](../screenshots/guides/builder-2-add-image.png)

4. Choose the picture. Its alt text comes along.

![Choosing a picture](../screenshots/guides/builder-3-pick-image.png)

## 4. Set the button

Click the button and type what happens when someone clicks it: _Shop the spring roast_ rather than _Click
here_. Then fill in **Link** on the right.

![The button's settings, with Link outlined](../screenshots/guides/builder-4-button.png)

> [!TIP]
> Most readers skim. One picture, two or three sentences and one button usually do better than a page
> of text. If you have several things to say, put the most important one first.

## 5. Make it personal

While typing text, choose **Merge tag** and pick a detail, such as the first name. Always give a
fallback for people whose name you do not have:

| You type                              | Amara sees  | Someone without a name sees |
| ------------------------------------- | ----------- | --------------------------- |
| `Hello {{contact.first_name}}`        | Hello Amara | Hello                       |
| `Hello {{contact.first_name\|there}}` | Hello Amara | Hello there                 |

You can also show a whole section only to some people:

1. Select the section: click a block, then **Section** at the top of the right panel.
2. Under **Show to**, choose **Only contacts who match**.
3. Set the rule, for example **Plan** **is** _Pro_.

![Showing a section only to contacts on the Pro plan](../screenshots/guides/builder-5-show-to.png)

One campaign can then carry an offer for new customers and another for old ones. Leave the unsubscribe
link in a section that everyone sees.

## 6. Check it

- **Issues** at the top lists problems, such as a missing link or text that is hard to read on its
  background. Choose one to go to it.
- **Preview** shows the email as it will be sent. Switch between **Desktop**, **Tablet** and **Mobile**: more
  than half of your readers may be on a phone. **Plain text** is the version for people whose inbox
  shows no design.

![The preview](../screenshots/guides/builder-6-preview.png)

## 7. Use it

Everything is saved already. Now you can:

- choose it under **Start from** when you make a [campaign](./first-campaign.md). The campaign gets its
  own copy, so the original stays as it is;
- save it as a template for your team with **⋯ → Save as template**;
- take it elsewhere with **Export**.

![The export menu](../screenshots/guides/builder-7-export.png)

If you spoil something, **Undo** goes back step by step, and **History** has earlier versions of the
whole email.

## Next

- [Brand kits](../user-manual/brand-kits.md): your colours, fonts and logo in one click.
- [Saved sections](../user-manual/templates-and-reusable-content.md#saved-sections): one footer for every
  email.
- Reference: [Email builder](../user-manual/email-builder.md)
