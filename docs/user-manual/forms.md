# Forms

Sign-up forms let people subscribe to an audience from your website, or from a page Mailora hosts.

![The forms list](../screenshots/forms/forms-list.png)

For a complete example, from the first question to the new contact, see
[Put a sign-up form on your website](../tutorials/sign-up-form.md).

## Create a form

_Marketing managers, administrators and owners._

1. Go to **Forms** and choose **New form**.
2. Enter a **Name** (only your team sees it) and choose what to **Start from**: **Newsletter
   sign-up**, **Pop-up offer**, **Event registration** or **Minimal**. Each sets a type (**Embedded
   form**, **Pop-up form** or **Landing page**), fields and text, all of which you can change.
3. Choose the **Audience people subscribe to** (or **Choose later**).
4. Choose **Create form**. The editor opens, with a live **Preview**.

## Set it up

![The form editor](../screenshots/forms/form-editor.png)

- **Details:** name, **Shown as** (the type), audience and **Tags to add (optional)** to everyone who signs up.
- **Fields:** the email address is always there. Under **New question**, choose a type, then type the
  question (and its choices, one per line). Mailora makes a contact field to keep the answers, so
  you can use them in segments and merge tags. **Add a field** adds first name, last name or a contact
  field you already have. Each field has a **Label** and **Required**, and **Shown as** where it can be
  asked in more than one way.

  | Type                                  | What visitors get                   | Kept as                                |
  | ------------------------------------- | ----------------------------------- | -------------------------------------- |
  | **Short text**, **Long text**         | One line, or a larger box           | Text, up to 500 characters on one line |
  | **Phone number**, **Website address** | A line that is checked              | Text                                   |
  | **Drop-down list**, **Single choice** | One of your choices                 | Text                                   |
  | **Multiple choice**                   | Any of your choices                 | Text, such as `News, Events`           |
  | **Number**, **Rating (1 to 5)**       | A number, or five options           | Number                                 |
  | **Date**                              | A date picker                       | Date                                   |
  | **Tick box**                          | A box; not ticked means no          | Yes or no                              |
  | **Yes or no**                         | Two options; can be left unanswered | Yes or no                              |
  | **Must agree**                        | A box people must tick to sign up   | Yes or no                              |

  ![Adding a question](../screenshots/guides/form-2-question.png)

  ![A question's settings](../screenshots/guides/form-3-field.png)

  To find people by a multiple choice answer, use **contains** in a segment.

- **Text:** the **Heading**, **Introduction**, **Button** text, and the **Consent notice** shown above
  the button. The notice is kept with each subscription as a record of consent; add your **Privacy
  policy address (optional)**.
- **After sign-up:** the **Thank-you message**, and **Then**: **Show the message in place of the
  form**, **Show the message on a thank-you page** or **Send people to your own page**.
- **Look:** button, background and text colours, and corner rounding.
- **Pop-up** (pop-up forms only): show it **After a delay** or **When the visitor is about to leave
  (desktop)**, and **Show to each visitor at most once every (days)**.
- **Websites:** **Allowed websites (optional)**, one domain per line. With a list, other websites
  cannot show or submit the form.

Changes are saved with **Save changes**. When the form is live, saved changes appear on your website
at once.

## Double opt-in

If the audience asks new sign-ups to confirm (see [Audiences](./audiences-and-contacts.md#audiences)),
people who sign up get an email with a confirmation link and stay **Pending confirmation** until they
use it. Recommended: it keeps mistyped and fake addresses off your list.

## Publish and add it to your website

Choose **Publish**. **Share and embed** then gives you:

- **Hosted page**: a link to the form on its own page, to share anywhere;
- **Embed: paste where the form should appear** (or **Pop-up: paste before `</body>`**): a short
  script for your website;
- **Without scripts: an iframe of the hosted page**, for sites that do not allow scripts.

![A form embedded in a website](../screenshots/guides/form-9-embedded.png)

Use **Copy** beside each. **Unpublish** takes the form offline. The hosted page works on phones:

| The hosted form on a phone                                                 |
| -------------------------------------------------------------------------- |
| ![The hosted form on a phone](../screenshots/forms/hosted-form-mobile.png) |

Forms are protected against bots with a hidden field and rate limits; no puzzle is shown to
visitors.

## Results

**Last 30 days** shows **Views**, **Sign-ups**, **Conversion**, **New contacts** and **Confirmed
(double opt-in)**. Views count every load of the form, including by bots, so conversion is an
estimate. A form can also start an [automation](./automations.md).
