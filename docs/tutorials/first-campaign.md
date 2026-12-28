# Send your first campaign

You will make an audience, write an email from a ready-made template, check it, send it, and read the
results.

**You need:** a [verified sending domain](../campaign-guide/sending-domain.md), a few people who
agreed to hear from you, and the role of marketing manager, administrator or owner.

## 1. Make an audience

An **audience** is a list people subscribe to. Every campaign goes to one.

1. Choose **Audiences** in the menu.
2. Type a **Name**, such as _Newsletter_. People see it on the unsubscribe page, so choose one that
   means something to them. The **Description** is only for your team.
3. Leave **Ask new sign-ups to confirm by email** ticked. People who join through a form then prove
   that the address is theirs, which keeps mistyped and fake addresses off your list.
4. Choose **Create audience**.

![The new audience form, with Create audience outlined](../screenshots/guides/campaign-1-audience.png)

Now add people. For a handful, use **Contacts → Add contact**; for a list, see
[Import contacts](./import-and-segment.md). Only people whose status is **Subscribed** receive
campaigns.

> [!WARNING]
> Only add people who agreed to receive email from you. Bought or collected lists lead to spam
> complaints, and complaints make mailbox providers send even your good email to spam.

## 2. Create the campaign

1. Choose **Campaigns**, then **New campaign**.
2. Leave **Kind** on **Campaign**: one email, sent once, to an audience. (The other two kinds are for
   [emails your app sends](../user-manual/campaigns.md#transactional-emails) and for
   [new blog posts](../user-manual/campaigns.md#rss-campaigns).)
3. Type a **Campaign name**. Only your team sees it.
4. Under **Start from**, choose a **Mailora template**, such as _Product launch_. You can also start
   from a blank email or from one you made before.
5. Choose **Create campaign**.

![The new campaign window](../screenshots/guides/campaign-2-new.png)

## 3. Read the checks

The campaign opens as a draft. The **Checks** card at the top right tells you what is still missing.
You do not have to remember a list: work until it says **Ready to send.**

![A new campaign, with its list of checks outlined](../screenshots/guides/campaign-3-checks.png)

| Label        | Meaning                                        |
| ------------ | ---------------------------------------------- |
| **Must fix** | The campaign cannot be sent until this is done |
| **Check**    | It can be sent, but look at this first         |
| **Tip**      | A suggestion that usually improves results     |

## 4. Fill in who it is from, and to whom

| Field            | What to put there                                                                |
| ---------------- | -------------------------------------------------------------------------------- |
| **Sender name**  | The name people know you by. It is the first thing they see                      |
| **Sender email** | An address at your verified domain                                               |
| **Reply-to**     | Only if replies should go somewhere else                                         |
| **Subject**      | What is in it for the reader, in about 50 characters: phones cut off longer ones |
| **Preview text** | The line inboxes show after the subject. Add to the subject; do not repeat it    |
| **Audience**     | The audience from step 1                                                         |
| **Segment**      | Optional: only [some of the people](./import-and-segment.md) in the audience     |

`{{contact.first_name|friend}}` in the subject becomes each person's first name, or _friend_ when you do
not know it. This is a **merge tag**.

Choose **Save changes**. The checks refresh.

![The filled-in details, with Save changes outlined](../screenshots/guides/campaign-4-details.png)

## 5. Design the email

In the **Email** card, choose **Edit email**. Click any text to change it. Give the button a link, and
fill or delete the empty image: both are things the checks insist on. Changes save by themselves.

![The campaign's email in the builder](../screenshots/guides/campaign-5-builder.png)

[Design an email](./design-an-email.md) explains the builder step by step. Keep the **Unsubscribe**
link at the bottom: a campaign cannot be sent without one. Go back with the arrow at the top left.

## 6. Send yourself a test

When the checks say **Ready to send.**, tick your own name under **Send a test** and choose **Send
test**.

![Sending a test](../screenshots/guides/campaign-6-test.png)

Open it on your computer **and** your phone, then:

- read it aloud: you will hear mistakes you did not see;
- click every link;
- look at the subject and preview text in the list of emails, not only the open email.

## 7. Send it

1. Under **Send**, choose **Send now**, or **Schedule** and a time.
2. Choose **Send campaign…**.

![The send card, with Send campaign outlined](../screenshots/guides/campaign-7-send.png)

3. Mailora shows how many people will receive it. If the number surprises you, choose **Cancel** and
   look at the audience and segment again.
4. Tick **Yes, send to … people** and choose **Send now**.

![Confirming the number of people](../screenshots/guides/campaign-8-confirm.png)

You can still **Pause** or cancel while it is sending, but an email that has left cannot be called
back.

## 8. Read the results

The campaign's page now shows its **Report**. Figures refresh every few minutes. Most people who will
open an email do so within two days, so do not judge it in the first hour.

![The campaign's report](../screenshots/guides/campaign-9-report.png)

| Figure                  | What it tells you                        | If it is poor                                                                                     |
| ----------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Opened (estimated)**  | Whether the sender and subject worked    | Try another subject, or [test two](../user-manual/campaigns.md#test-subject-lines-first-a-b-test) |
| **Clicked (estimated)** | Whether the content and button worked    | One clear button beats five links                                                                 |
| **Unsubscribed**        | Whether it was what people signed up for | Send less often, or to a [segment](./import-and-segment.md)                                       |
| **Bounced**             | Whether the addresses exist              | Clean the list; use double opt-in                                                                 |
| **Complaints**          | How many marked it as spam               | Stop and check [where the list came from](../campaign-guide/audience-and-consent.md)              |

Opens and clicks are **estimates**: some mail apps open every email by themselves, and Mailora leaves
those out where it can recognise them. Clicks are the more reliable of the two.

After a few campaigns, **Overview** shows how things are going over time.

![The overview after a campaign](../screenshots/guides/overview-active.png)

## Next

- [Put a form on your website](./sign-up-form.md), so that the list grows by itself.
- [Welcome new subscribers automatically](./welcome-automation.md).
- [Improving deliverability](../campaign-guide/improving-deliverability.md): staying out of the spam
  folder.
