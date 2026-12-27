# Campaigns

A campaign is one email sent once to an audience, or to part of one. For advice on each step, see
the [campaign setup guide](../campaign-guide/index.md).

## The campaigns list

**Campaigns** lists your campaigns under **Current** and **Archived**, each with its status, subject,
audience and when it was sent or scheduled. **Duplicate** copies a campaign into a new draft;
**Archive** moves a finished one out of the way (and **Unarchive** brings it back).

![The campaigns list](../screenshots/campaigns/campaign-list-sent.png)

## Create a campaign

_Campaign managers, marketing managers, administrators and owners._

1. Choose **New campaign**.
2. Enter a **Campaign name** (only your team sees it).
3. **Start from** **A blank email**, a Mailora template, one of your templates, or one of your
   emails. The campaign gets its own copy of the email: changing it never changes the original.
4. Choose **Create campaign**.

## Fill in the details

On the campaign page, under **Details**:

- **Sender name** and **Sender email** (an address at your own, verified domain), and **Reply-to
  (optional)**: replies go to the sender email when this is empty.
- **Subject** and **Preview text**. Merge tags such as `{{contact.first_name|there}}` work in the
  subject.
- **Recipients**: the **Audience**, a **Segment (optional)**, and **Leave out audiences** and
  **Leave out segments**.
  Unsubscribed, pending, bounced and suppressed contacts are always left out.
- **Tracking**: **Track opens** and **Track clicks**, both on by default.

Choose **Save changes**.

### Test subject lines first (A/B test)

Under **A/B test**, choose **Test other subject lines on a sample first**.

- **Version A** is the subject and sender name above. Enter **Version B subject** and, if you want a
  different sender name for it, **Version B sender name (optional)**. **Add version C** for a third.
- **Test on**: the share of recipients in the test (10–50 %), chosen at random and split evenly
  between the versions. Each version needs at least 25 people.
- **Pick the winner by**: **Open rate** or **Click rate** (the surer measure when the email has
  links: some mail apps open every email). That kind of tracking must be on.
- **Choose after**: how long to wait, from 1 hour to 3 days.

When you send, the sample gets the versions and everyone else waits. The wait starts once the
test emails have gone (so a pause does not cut it short). When the time is up, the
version with the best rate goes to everyone else (A wins a tie). While the test runs, the
**A/B test** card shows each version's open and click rates in the sample; **Choose B** (or any
version) sends that one to everyone else straight away. Test emails use version A.

![A draft campaign](../screenshots/campaigns/campaign-editor.png)

Under **Email**, **Edit email** opens the campaign's email in the [builder](./email-builder.md), and
**Preview** shows it as it will be sent.

## Checks

**Checks** shows how many people will receive the campaign and how many are left out, and lists
anything that stops it being sent (marked **Must fix**), worth checking (**Check**) or a suggestion
(**Tip**). **Check again** refreshes
it. When nothing blocks sending it says **Ready to send.** See
[Designing and testing](../campaign-guide/design-and-testing.md#_3-read-the-campaign-checks) for the
common checks and their fixes.

Next: [send a test, then send or schedule](./test-emails-and-scheduling.md).

## After sending

The campaign page then shows:

- **A/B test** (for a test): each version's results in the sample, and which won;
- **Delivery**: progress, and each recipient with their status (sent, skipped, not sent, bounced,
  unsubscribed) and the reason;
- **Report**: opens, clicks, bounces, complaints and unsubscribes, a chart of engagement over time,
  clicks per link, and devices and mail apps. **Export report** downloads the figures as CSV;
  **Export recipient activity** builds a file of each recipient's activity in the background, for
  you to download from **Exports** (see [Imports and exports](./imports-and-exports.md#your-exports)).

![A sent campaign](../screenshots/campaigns/campaign-sent.png)

How to read the figures: [Reading the report](../campaign-guide/scheduling-and-monitoring.md#_4-read-the-report).
Once scheduled, a campaign's details and email can no longer be changed.
