# Campaigns

A campaign is one email sent once to an audience, or to part of one. For advice on each step, see
the [campaign setup guide](../campaign-guide/index.md). A
[transactional email](#transactional-emails), such as a receipt, is made the same way and sent by
your own app, one person at a time.

New to campaigns? [Send your first campaign](../tutorials/first-campaign.md) shows every step with an
example.

## The campaigns list

**Campaigns** lists your campaigns under **Current** and **Archived**, each with its status, subject,
audience and when it was sent or scheduled. **Duplicate** copies a campaign into a new draft;
**Archive** moves a finished one out of the way (and **Unarchive** brings it back).

![The campaigns list](../screenshots/campaigns/campaign-list-sent.png)

Drafts wait here until you finish them:

![The campaigns list with drafts](../screenshots/campaigns/campaign-list.png)

## Create a campaign

_Campaign managers, marketing managers, administrators and owners._

1. Choose **New campaign**.
2. Choose the **Kind**: **Campaign**, or
   **[Transactional email](#transactional-emails)**.
3. Enter a **Campaign name** (only your team sees it).
4. **Start from** **A blank email**, a Mailora template, one of your templates, or one of your
   emails. The campaign gets its own copy of the email: changing it never changes the original.
5. Choose **Create campaign**.

![The kinds of campaign](../screenshots/guides/campaign-kinds.png)

| Kind                    | Choose it when                                                          | Who receives it                       |
| ----------------------- | ----------------------------------------------------------------------- | ------------------------------------- |
| **Campaign**            | You have news, an offer or an invitation                                | An audience, once                     |
| **Transactional email** | Your app or shop must send a receipt, a reset link or a delivery notice | One person each time                  |
| **RSS campaign**        | You publish posts, and subscribers should hear about them               | An audience, when there are new posts |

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

![Setting up an A/B test](../screenshots/guides/ab-test.png)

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

To learn something from a test, change one thing at a time: a question against a statement, or with and
without a name. With a small audience the difference is often chance; the 25 people each version needs is
the least that will run, not a promise of a clear answer.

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

Choosing **Unsubscribe** in an email opens this page. People do not have to sign in or give a reason:

![The unsubscribe page](../screenshots/guides/unsubscribe-page.png)

How to read the figures: [Reading the report](../campaign-guide/scheduling-and-monitoring.md#_4-read-the-report).
Once scheduled, a campaign's details and email can no longer be changed.

## Transactional emails

A transactional email is an email your own app sends to one person when something happens: a
receipt, a password-reset link, a shipping notice. You design it in Mailora and send it from your
verified domain. Mailora sends it, tracks it and reports on it like a campaign.

It is listed with your campaigns, marked **Transactional**. It has a sender, a subject and its own
email like a campaign, but **no audience and no A/B test**: it goes to whoever your app names.

1. Create it with **New campaign**, choosing **Transactional email**.
2. Under **Data fields**, add the values your app will send with each email, such as `order_id`
   (lower-case letters, digits and underscores; up to 20). Use them in the subject and the email as
   `{{data.order_id}}`, with a fallback if one may be missing: `{{data.total|unknown}}`.
3. Fill in the sender and subject, and design the email. It needs no unsubscribe link: it is not a
   list email.
4. When the checks pass, choose **Start sending…**, then **Start**.
5. In your app, send each email with an API key that has **Send transactional emails** (see
   [Integrations](./integrations.md#api-keys)). **Send it from your app** on the email's page shows
   the request, ready to copy:

   ```bash
   curl -X POST https://<your Mailora address>/api/v1/transactional/<id>/send \
     -H "Authorization: Bearer $MAILORA_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"to":"person@example.com","data":{"order_id":"A-100"},"idempotencyKey":"order-A-100"}'
   ```

![A transactional email and the request that sends it](../screenshots/guides/transactional.png)

What happens to each request:

- An address that is not a contact yet becomes one, in no audience and with no subscription (it
  counts towards your plan's contacts).
- It is sent even to someone who unsubscribed from your lists: it is their receipt. Bounced,
  complained and suppressed addresses are skipped.
- Each email counts towards the month's emails, including emails still waiting to be sent; when
  they are used up, requests are refused.
- Sending the same `idempotencyKey` again returns the first message and sends nothing, so a retried
  request never sends twice. Use a new key for each email: the same key for another address is
  refused.
- Line breaks in a value become spaces in the email.
- The data is deleted once the email is sent, and when the person's contact is deleted.

While it is live, **Pause** to change the email or its settings: requests are kept meanwhile and
sent when you **Resume**, which checks the email again first. Links in emails already sent keep
working after a change. **Stop for good** refuses all further requests. **Delivery** and **Report**
on its page show every message so far.

Mailora may pause it too. If the email's sending domain stops working, or the email cannot be
prepared, change it and resume. If the month's emails run out, or the organisation is suspended, it
resumes by itself when that is resolved, and it cannot be changed until then.

## RSS campaigns

An RSS campaign tells your subscribers about your blog's or site's new posts. Mailora checks your
feed daily or weekly; each time there are new posts, it sends them to your audience in an email
called an **issue**. No new posts, no email.

1. Create it with **New campaign**, choosing **RSS campaign**. Its email already has an **RSS
   posts** block, after the first section: that is where each issue shows the posts.
2. Under **Feed**, enter the feed's address (an RSS or Atom feed starting with `https://`, such as
   `https://example.com/feed.xml`), how often (**Daily**, or **Weekly** on a day), the hour and
   time zone (yours to start with), and the most posts in one email (1–10).
   ![The feed's settings](../screenshots/guides/rss-campaign.png)

3. Fill in the sender, subject and audience as for a campaign, and design the email. Select the
   **RSS posts** block to choose whether each post shows its first lines, and the button's label
   and colours (an empty label means no button: the title links to the post). The preview and test
   emails show two sample posts.
4. When the checks pass, choose **Start…**, then **Start**.

From then on, at each check, posts published since you started it that were not sent before go
out in a new issue, newest first, up to the most you chose (if there are more, the older ones are
not sent later). Each post shows its title (linked to
the post), its first lines and a button. Post text is shown as plain text.

Each issue is sent like a campaign: it is checked first (your plan's emails, the audience, the
sending domain), and has its own page with its delivery and report. Issues are not in the campaigns
list: the RSS campaign's page lists the latest ones, and each issue links back to it.

While it is active, the page shows when the feed is checked next and was last read. If the feed
could not be read, the reason is shown under **Issues**, and the feed is tried again at the next
check. Checks also wait while your organisation is suspended.

**Pause** to change the email, the feed or the schedule: the feed is not checked meanwhile, and the
changes are checked when you **Resume**. Checks missed while paused are not made up, but posts
published meanwhile go in the next issue. **Stop for good** ends it; issues already sent stay.
