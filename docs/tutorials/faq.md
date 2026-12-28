# Questions and answers

## Sending

### Why can't I choose Send campaign?

Something in **Checks** is marked **Must fix**. The usual ones:

| The check says                            | Do this                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| Enter the sender name / address / subject | Fill it in under **Details** and choose **Save changes**                                      |
| Choose the audience to send to            | Choose one under **Recipients**                                                               |
| Choose an image                           | An image block is empty: choose a picture, or delete the block                                |
| Add the address the button opens          | Select the button in the builder and fill in **Link**                                         |
| Something about an unsubscribe link       | Put one in a section that everyone sees. A footer from **Sections** has it                    |
| Something about the sending domain        | [Verify the domain](../campaign-guide/sending-domain.md), or use an address at a verified one |

If there are no **Send** buttons at all, your role cannot send. Ask an administrator.

### Why do fewer people receive it than are in the audience?

Only **Subscribed** people do. Mailora leaves out people who are pending, unsubscribed, bounced or
suppressed, those outside the segment, and those in anything you chose to leave out. **Checks** shows how
many were left out; afterwards **Delivery** gives the reason for each person.

### Can I take back an email?

No, nobody can. While a campaign is still sending you can **Pause** or cancel it, which stops the emails
that have not left yet. For a wrong link or price, a short correction to the same people works best.

### My campaign paused by itself. What now?

The reason is at the top of its page: usually the sending domain, the email provider, or the month's
emails being used up. Solve that, then choose **Resume**. Nobody receives it twice.

### Our email lands in the spam folder

Check in this order:

1. The domain is **Verified** and has a DMARC record ([Deliverability](../user-manual/deliverability.md)).
2. Bounces are below 2 % and complaints below 0.1 %.
3. Everyone on the list asked for the email, and recently enough to remember it.
4. The email has some text, not only one large picture.

A new domain has to earn trust: begin with the people who know you best and increase over a few weeks. See
[Improving deliverability](../campaign-guide/improving-deliverability.md).

## Contacts

### Can I subscribe someone who unsubscribed?

Not yourself. They can sign up again through a form and confirm by email, or you can choose **Ask to
re-confirm** on their page, which marks them as pending until they agree.

### An import says "Could not import"

Download the problem rows: the file has the reason for each. Most are mistyped addresses, dates that are
not written as `2026-12-31`, or text in a number field. Correct that file and import it again.

### What is the difference between a tag, a field and a segment?

- A **field** holds a detail: City is _Durban_.
- A **tag** is a label you put on or take off: _VIP_.
- A **segment** is a question that uses fields, tags and more: _VIP and in Durban_. You never add people to
  it; they match or they do not.

### Someone asks me to delete their data

Open the contact and choose **Delete contact**. Their details and history are removed for good. If they
only want no more email, use **Suppress address** instead: that also prevents a later import from bringing
them back.

## Forms

### The form does not appear on my website

1. Is it **Published**?
2. Is your domain listed under **Websites**? With a list there, all other websites are refused. Write
   `www.example.com` as well as `example.com`, or `*.example.com` for all subdomains.
3. Does your website allow scripts in that place? If not, use the **iframe** code.
4. A pop-up hides for the number of days you set after it was shown once. Try a private window.

### People sign up but are not subscribed

They are **Pending**: they have not used the link in the confirmation email. Mention the email in the
thank-you message, and ask people to look in their spam folder.

## Results

### Why are open rates called estimates?

Mail apps report an open by loading a tiny picture. Apple Mail loads it for everyone, and some people block
all pictures. Mailora leaves out the automatic opens it recognises, but no system can know for certain.
Clicks are surer.

### Why do two figures differ slightly?

Figures refresh every few minutes, and not all at the same moment. Rates of opens and clicks also leave out
bounced emails, while the bounce rate counts them.

## Account and plan

### I lost the phone with my authenticator app

Use one of your **recovery codes** in place of the code. Without those, contact the people who run your
Mailora server. See [Two-factor sign-in](../user-manual/settings.md#two-factor-sign-in).

### What happens when we reach a limit of our plan?

You cannot add more of that thing until you upgrade or remove some. A campaign that runs out of emails
part-way pauses and carries on next month, or at once after an upgrade. Nothing is deleted. See
[Billing](../user-manual/billing.md).

### I do not see a button that the manual mentions

Your [role](../user-manual/index.md#what-each-role-can-do) does not include it: Mailora hides what you
cannot use.
