# Test emails and scheduling

## Send a test

Always send yourself a test before sending a campaign.

1. On the campaign page, under **Send a test**, tick up to five members of your organisation.
2. Choose **Send test**.

You can also send one while designing: choose **Send test** at the top of the
[email builder](./email-builder.md) (on a phone, under **More actions**, **⋯**). It works for saved
emails, templates and a campaign's email, and saves your latest changes first. A saved email or
template has no subject line yet, so the test uses its name.

Tests have "[Test]" before the subject. Merge tags are filled in with each team member's own name,
and the unsubscribe link opens a page that explains it is a test, so nobody is unsubscribed. Up to 30
tests can be sent an hour; the card says how many remain.

![Sending a test](../screenshots/campaigns/send-test.png)

Tests come from the server's own address, not your sender address. They show your content, not your
domain's authentication. A [checklist for tests](../campaign-guide/design-and-testing.md#_4-send-a-test)
is in the campaign guide.

## Send now or schedule

_Members who can send campaigns: campaign managers, marketing managers, administrators and owners._

1. In the last card on the right, choose **Send now**, or **Schedule** and a **Send at** time (up to a year
   ahead, in your browser's time zone).
2. Choose **Send campaign…** or **Schedule campaign…**.
3. The dialog (**Send this campaign?** or **Schedule this campaign?**) shows how many people will
   receive it. Tick **Yes, send to … people**, then **Send now** or **Schedule**.

![Scheduling a campaign](../screenshots/campaigns/schedule-dialog.png)

If the number of recipients changed while the dialog was open (an import finished, someone
unsubscribed), Mailora shows the new number and asks you to confirm again.

## Change your mind

| Status                        | What you can do                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| **Scheduled**                 | **Unschedule** returns it to a draft, to edit or send later; or **Cancel campaign** |
| **Queued** or **Sending**     | **Pause**, or **Cancel campaign** to stop for good                                  |
| **Paused**                    | **Resume** carries on with the people not yet sent; or **Cancel campaign**          |
| **Cancelled** or **Not sent** | **Duplicate to try again** copies it into a new draft                               |

People already sent keep their email when a campaign is cancelled.

Mailora also pauses a campaign itself if the email provider refuses the sender or is unavailable, or
your plan's monthly email allowance runs out. The reason is shown at the top of the campaign page.

More on what happens during sending:
[Scheduling, sending and monitoring](../campaign-guide/scheduling-and-monitoring.md).
