# ADR-0029: RSS campaigns

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** §11, campaign types ("RSS").

## Context

Organisations with a blog or a news page want their subscribers told about new posts without
writing a campaign each time. The usual answer is an RSS-to-email campaign: a feed checked on a
schedule, with an email sent only when there is something new. Mailora already has the pieces:
campaigns with an audience, checks and dispatch (ADR-0009), delivery (ADR-0010), a protected fetch
for outside addresses (image import, ADR-0022), and campaign kinds that stay `sending` and take
work over time (ADR-0013, ADR-0028).

## Decision

### A kind of campaign

`campaigns.kind` gains `rss`. People make one from **New campaign** by choosing "RSS campaign".
Like a campaign it has a sender, a subject, an audience (with a segment and exclusions), tracking,
the checks and test sends, and its own email. It has **no A/B test and no data fields**: the API
refuses those settings for it (400), and refuses a feed (`rss`) for every other kind.

Its settings (`campaigns.rss`, validated by `rssSettingsSchema`): the feed's `https://` address,
`daily` or `weekly` (with a weekday), the hour, an IANA time zone (the creator's browser zone by
default) and the most posts in one email (1–10).

### The email: an "RSS posts" block

A new block type `rss` (show summaries, button label and colours) marks where the posts go. A new
RSS campaign's email gets one after its first row. The builder offers it only in an RSS
campaign's email. For each issue, `expandRssBlocks` replaces it with ordinary blocks: per post a
heading (the title, linked to the post), a text block (the summary) and a button, with dividers
between posts. **The renderer never sends an RSS block**: previews and test emails show two sample
posts in its place. The checks require the block in an RSS campaign (`RSS_BLOCK_MISSING`) and
refuse it in any other campaign or automation email (`RSS_BLOCK_NOT_HERE`), where it would send
nothing. They also expand the email with the most posts allowed, each at its longest
(`largestRssItems`), and refuse it if that would break the document's limits
(`RSS_EMAIL_TOO_LARGE`, for example more than 50 blocks in the block's column), so an issue can
always be made.

### Lifecycle

- **Start** (`POST /api/campaigns/:id/start`, as for a transactional email): runs the checks,
  stores the checked email in `sent_document`, sets `sending`, `started_at`, `rss_since = now`, and
  the first check at the next slot (`nextRssSlot`, in the campaign's time zone, strictly after
  now; a local hour skipped by a daylight-saving change moves to a real time).
- **Pause** stops the checks. While paused the email and the settings can change
  (`isCampaignChangeable`). **Resume** checks again, stores the new `sent_document`, and sets the
  next check to the next slot: **missed checks are not made up**, but posts published meanwhile
  are still new at the next check.
- **Stop for good** (cancel): never checked again. Issues already sent stay.
- **Schedule** is refused: an RSS campaign is started.
- An RSS campaign **sends nothing itself**: delivery skips it, resuming queues no delivery job, and
  the sweep of campaigns in delivery never finds it (it has no recipient rows).

### Checking the feed

A pg-boss queue `campaigns.rss-tick` runs every 5 minutes (one at a time). It asks the SECURITY
DEFINER function `app_due_rss_campaigns(limit)` for due campaigns (`kind = 'rss'`, `sending`,
`rss_next_check_at <= now()`, in an active organisation; ids only; partial index
`campaigns_rss_due_idx`) and checks them up to 8 at a time, in batches of 50, until none are due or
4 minutes have passed (the next tick carries on). A suspended organisation's feeds wait; once it is
active again each is checked once, not once per missed slot. For each:

1. **Claims it** under its organisation's RLS by moving `rss_next_check_at` 10 minutes ahead (a
   lease): another worker, or a later tick, skips it; a crash retries after the lease.
2. **Reads the feed outside any transaction** through `fetchImage`'s protections: `https://`
   only, the host resolved once and only public addresses connected to (also after each of at most
   3 redirects), 15 s, at most 2 MB.
3. **Parses** it with `htmlparser2`'s `parseFeed` (RSS, Atom, RDF; at most 200 posts), decoded
   in the encoding its XML declaration names (UTF-8 otherwise). Nothing from the feed reaches an
   email uncleaned: titles (200 characters) and summaries (300) lose their markup, have their
   entities decoded (descriptions are often HTML in CDATA or escaped), lose control characters,
   and have every pair of adjacent braces split by a space, so a post can never be read as a
   merge tag, nor as a malformed one that would stop its issue; they are cut by whole characters.
   Links are resolved against the feed's address (after redirects) and must be plain `http(s)`
   addresses with a dotted host and without quotes, brackets or braces, or the post has no link.
   Each post's id is a hash of its guid, link or title.
4. In a second transaction, **locks the campaign** and gives up if it was paused, stopped or its
   settings changed meanwhile. A post is new if it was not seen before and, when dated, was
   published after `rss_since`; undated posts present at the first successful read are the
   feed's past and only remembered. The newest `maxItems` new posts are sent; every new post is
   remembered (`rss_seen`, the last 500 ids), so posts beyond `maxItems` are never sent.
5. **Makes an issue** when there are new posts: a regular campaign with `rss_parent_id`, the
   parent's sender, subject, audience, segment, exclusions and tracking, named `<name> · <date>`,
   whose email is the parent's `sent_document` with the posts in place of the block. It is
   `scheduled` for now and its `campaigns.dispatch` job is queued in the same transaction, so
   **dispatch checks, freezes and sends it exactly like a scheduled campaign** (plan limits,
   recipients, sending domain). An audit entry `campaign.rss_issue` records it.
6. **Records the check**: `rss_last_checked_at` (the last successful read), `rss_last_error` (or
   null), `rss_seen`, and the next slot. A feed that cannot be read, or is not a feed, records the
   error and is tried again at the next slot. If no issue can be made (the organisation has the
   most campaigns it may have, or the email cannot be made), the error says so and the posts that
   would have been sent are not remembered, so the next check tries again. Any unexpected error
   in this step also records an error and waits for the next slot, rather than reading the feed
   again at every lease.

### Issues

An issue is an ordinary campaign: it has its own page, delivery log and report. Issues are left out
of the campaign list (`rss_parent_id is null`) and listed on their RSS campaign's page (the latest
20, with the total). An issue's page links back to its RSS campaign. Issues and RSS campaigns count
towards the organisation's campaigns (`CAMPAIGN_LIMITS.campaigns`). An RSS campaign with issues has
started, so the app archives it rather than deleting it; should its row be removed anyway, its
issues stay: the foreign key `campaigns_rss_parent_fk` (written by hand in migration 0047) clears
only `rss_parent_id`. An issue's email has no version history entry: it is made, not edited.

## Consequences

- Posts reach subscribers without anyone writing a campaign; an issue is sent, checked and
  reported like any campaign, with no second sending path.
- Feed content is untrusted: it is reduced to plain text and safe links before it reaches an email,
  and the fetch cannot reach private addresses.
- An issue's email is the version checked at start or resume; changing the email means pausing,
  which the page says.
- Missed checks (while paused, while the organisation is suspended, or when the worker was down
  for longer than a slot) are not made up at once; new posts go in the next issue.
- Posts beyond the most per email are dropped, not carried over. A post that stays in the feed for
  more than 500 newer posts can fall out of `rss_seen`; if it is undated it would then be sent
  again (accepted: feeds rarely keep that many).
- Checks run 8 at a time: about 100 slow feeds (15 s each) a minute; more due at the same slot are
  checked by later ticks.
- Not built: feeds behind authentication, images from posts (`media:content`), and per-post
  layouts beyond title, summary and button.
