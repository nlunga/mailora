# Put a sign-up form on your website

You will make a form that asks your own questions, put it on a web page, and follow one person from the
form to your contact list.

**You need:** an [audience](./first-campaign.md#_1-make-an-audience), and the role of marketing manager,
administrator or owner.

## 1. Create the form

Go to **Forms** and choose **New form**. Name it, choose what to start from, and choose the audience
people join.

![The new form window](../screenshots/guides/form-1-new.png)

| Start from             | Good for                                                             |
| ---------------------- | -------------------------------------------------------------------- |
| **Newsletter sign-up** | A page or a footer of your website                                   |
| **Pop-up offer**       | A discount or download, shown over the page after a few seconds      |
| **Event registration** | A complete page of its own, to link to from social media or a poster |
| **Minimal**            | An email address and a button, where space is short                  |

## 2. Ask your questions

The form starts with an email address and a first name. To ask something else, go to **Fields → New
question**:

1. Choose the type of answer, for example **Drop-down list**.
2. Type the **Question**.
3. For a choice, type the **Choices**, one on each line.
4. Choose **Add question**. The **Preview** shows the result.

![Adding a drop-down question](../screenshots/guides/form-2-question.png)

Which type should you use?

| You want to know                    | Use                                                                   |
| ----------------------------------- | --------------------------------------------------------------------- |
| One answer from two to five         | **Single choice**: every option is visible                            |
| One answer from many                | **Drop-down list**: takes one line                                    |
| Any number of answers               | **Multiple choice**                                                   |
| A score                             | **Rating (1 to 5)**                                                   |
| A phone number, or a website        | **Phone number**, **Website address**: typing mistakes are caught     |
| When: a birthday, an event          | **Date**: can start a [birthday email](../user-manual/automations.md) |
| How many                            | **Number**                                                            |
| A name, a town                      | **Short text**                                                        |
| An opinion                          | **Long text**                                                         |
| A clear yes or no                   | **Yes or no**: people can also leave it open                          |
| An extra they may switch on         | **Tick box**: not ticked means no                                     |
| Consent to your terms, an age limit | **Must agree**: nobody can sign up without it                         |

> [!TIP]
> Every question costs you sign-ups. Ask only what you will use in the next few months. You can ask the
> rest later, when people know you.

Each question makes a contact field for its answers. In the list of fields you can change the **Label**
and the choices, move the field with the arrows, make it **Required**, or ask the same thing another way
with **Shown as**.

![A question's settings](../screenshots/guides/form-3-field.png)

## 3. Write the text around it

- **Heading** and **Introduction:** say what people get and how often. _"New roasts and tasting events, once
  a month"_ is better than _"Subscribe to our newsletter"_.
- **Consent notice:** what people agree to. Mailora keeps this text with every subscription, as your
  record.
- **Privacy policy address:** the link most privacy laws ask for.
- **After sign-up:** a thank-you message, or a page of your own.
- **Look:** the button, background and text colours of your website.

## 4. Save and publish

Choose **Save changes**, then **Publish**. Until you publish, nobody can see the form.

![The form, ready to publish](../screenshots/guides/form-4-publish.png)

## 5. Put it on your website

**Share and embed** has the code. Choose **Copy** and paste it where the form should appear, in the HTML of
your page.

![The code to copy](../screenshots/guides/form-5-share.png)

| Your website                       | Where to paste                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| WordPress                          | A **Custom HTML** block on the page                                               |
| Shopify, Squarespace, Wix, Webflow | A block for custom code or HTML. Some of these ask for a paid plan to run scripts |
| Your own HTML                      | Anywhere inside `<body>`                                                          |
| No website, or scripts not allowed | Link to the **Hosted page**, or use the **iframe** code                           |

The form keeps its own style, whatever your website's style is:

![The form on a website](../screenshots/guides/form-9-embedded.png)

Later changes to the form appear on your website by themselves: you never paste the code again.

> [!NOTE]
> If your form should work only on your own site, list your domain under **Websites**. Other websites
> then cannot use it.

## 6. Try it as a visitor

Open the hosted page and sign up with your own address.

![A visitor fills in the form](../screenshots/guides/form-6-hosted.png)

Because the audience uses double opt-in, the visitor is asked to check their email:

![The thank-you message](../screenshots/guides/form-7-thanks.png)

The link in the email opens this page. They are subscribed only once they choose the button:

![Confirming the subscription](../screenshots/guides/form-8-confirm.png)

No email? Look in the spam folder first. Mailora sends one confirmation a day to each address, so a second
try on the same day sends nothing.

## 7. See the result

The person is now in **Contacts**, with their answers in the fields and a **History** that shows how and
when they agreed.

![The new contact, with answers and history](../screenshots/guides/form-10-contact.png)

You can now use the answers:

- in an email: `{{contact.how_do_you_brew|your favourite way}}`;
- in a [segment](./import-and-segment.md#_6-make-a-segment). For a multiple choice question, use
  **contains**, because the answers are kept together, as in `New roasts, Events`;
- to [show part of an email](./design-an-email.md#_5-make-it-personal) only to people who chose _Events_.

The form's page shows its views, sign-ups and conversion for the last 30 days.

## Next

- [Welcome new subscribers automatically](./welcome-automation.md)
- Reference: [Forms](../user-manual/forms.md)
