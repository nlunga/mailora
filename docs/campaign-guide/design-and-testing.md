# Designing and testing

## 1. Create the campaign

1. Go to **Campaigns** and choose **New campaign**.
2. **Start from** a saved email design, a template, or a blank email. The campaign gets its own copy:
   later changes to the original do not affect it, and the reverse.
3. Fill in the details:

| Field                                | Advice                                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| **Campaign name**                    | For your team only; recipients don't see it                                                                                       |
| **Sender name**                      | Who people recognise: your brand or a person at it                                                                                |
| **Sender email**                     | An address at your verified domain, ideally one that accepts replies                                                              |
| **Reply-to** (optional)              | Where replies go, if not the sender email                                                                                         |
| **Subject**                          | Short and specific; under about 50 characters reads fully on phones. Merge tags such as `{{contact.first_name\|there}}` work here |
| **Preview text**                     | Shown after the subject in most inboxes; use it to add to the subject, not repeat it                                              |
| **Audience**, **Segment** (optional) | Who receives it; **Leave out audiences** and **Leave out segments** remove people                                                 |
| **Tracking**                         | Opens (a small invisible image) and clicks (links pass through Mailora). Both on by default                                       |

Choose **Save changes**; the page then shows **All changes saved**. The checks update as you save.

![The campaign page with details, checks and the email](../screenshots/campaigns/campaign-editor.png)

## 2. Design the email

Choose **Edit email** to open the builder. A few rules make the biggest difference:

- **Keep the unsubscribe link** in the footer, with your organisation's name and postal address. The
  campaign cannot be sent without an unsubscribe link.
- **Balance images and text.** An email that is one large image is hard to read with images off and
  looks like spam to filters. Give every image alternative text.
- **One clear call to action**, as a button, near the top.
- **Check the mobile preview**: most email is read on phones.
- **Personalise with care:** `{{contact.first_name|there}}` shows "there" when a first name is
  missing.
- **Mind the size:** Gmail cuts off emails over about 102 KB. The builder warns you.

The builder's checks list missing links, images without alternative text, and other problems; fix
the ones marked as errors.

![The builder with its design checks](../screenshots/builder/builder-issues.png)

## 3. Read the campaign checks

Back on the campaign page, **Checks** lists everything that blocks sending (**Must fix**) and
warnings. Typical items:

| Check                                | Fix                                                                        |
| ------------------------------------ | -------------------------------------------------------------------------- |
| Sender domain not verified           | Verify it under **Deliverability** ([Sending domain](./sending-domain.md)) |
| Free-mail sender address             | Use an address at your own domain                                          |
| No unsubscribe link                  | Add one to the footer (the footer block has it)                            |
| Unknown merge tag in the subject     | Correct the spelling; the builder lists the available fields               |
| No recipients                        | The audience or segment has no subscribed, emailable contacts              |
| Subject over 80 characters (warning) | Shorten it                                                                 |

When nothing needs fixing, the checks say **Ready to send**.

## 4. Send a test

Under **Send a test**, choose up to five people from your team in **Send the test to**, then
**Send test**.
Tests carry "[Test]" in the subject, and merge tags are filled in with each team member's own name.

Check on a phone and on a computer, and in more than one mail app if you can:

- [ ] The subject and preview text read well together.
- [ ] Images load and have sensible alternative text.
- [ ] Every link and button goes to the right page.
- [ ] Personalisation looks right, including the fallback.
- [ ] The footer shows the unsubscribe link and your address.

Test emails come from the server's own platform address, so they show your content but not your
sender authentication. **Deliverability** shows whether your domain passes; people who run the server can
also follow [Email provider set-up](./sending-setup.md#_5-check-it).
