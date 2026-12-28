# Settings

Mailora has no single settings page. Each setting lives with the part of Mailora it affects:

| To change                                        | Go to                                                                   |
| ------------------------------------------------ | ----------------------------------------------------------------------- |
| Your name, email address and password            | **Your account**, under your name at the bottom of the menu (below)     |
| The organisation's name                          | **Organisation** in the menu (owners and administrators)                |
| Who is in the organisation, and their roles      | [Team](./organisations-and-team.md)                                     |
| Plan, card, billing details and invoices         | [Billing](./billing.md)                                                 |
| Sending domains (DKIM, SPF, DMARC)               | [Deliverability](./deliverability.md#sending-domains)                   |
| API keys and webhooks                            | [Integrations](./integrations.md)                                       |
| Custom fields and tags                           | [Contacts → Fields & tags](./audiences-and-contacts.md#fields-and-tags) |
| Double opt-in for an audience                    | [Audiences](./audiences-and-contacts.md#audiences)                      |
| Brand colours, fonts and logo                    | [Brand kits](./brand-kits.md)                                           |
| Sender name, address and tracking for a campaign | The campaign's **Details** ([Campaigns](./campaigns.md))                |

## Your account

Open **Your account** under your name at the bottom of the menu. Your account is yours alone: the
same name, address, password and two-factor sign-in in every organisation you belong to, whatever
your role.

![Your account](../screenshots/guides/account.png)

- **Name:** change it and choose **Save name**. Teammates see it in the team list.
- **Email address:** enter the **New email address** and your **Current password**, then choose
  **Send confirmation link**. Mailora emails a link to the new address and, at once, a notice to
  your current address. Open the link within 24 hours and choose **Confirm new address**; until
  then you keep signing in with the old address, and **Cancel change** stops it. Once confirmed,
  your previous address gets a notice with a link, **This wasn’t me: undo the change**, that works
  for 7 days: it puts the old address back, signs everyone out, stops the password working and
  sends a link to choose a new one. Two-factor sign-in turned on around the time of the change is
  turned off too (turn it on again once you are back in). If the new address already has a Mailora account, that
  address is sent a notice instead of a link, and nothing changes.
- **Didn't ask for a change?** If your current address gets a notice you did not expect, reset
  your password at once (**Forgot password?** on the sign-in page): that cancels the change and
  signs everyone out.
- **Password:** enter your **Current password** and the new one twice, then choose **Change
  password**. You stay signed in here and are signed out everywhere else, any email change waiting
  for confirmation is cancelled, and Mailora emails you a notice. Forgot it? Use **Forgot
  password?** on the sign-in page; that signs you out everywhere.
- Too many wrong current passwords pause password checks for the account, sign-in included, for a
  while.
- **Organisations:** switch or create one with the switcher at the top of the menu; leave one from
  [Team](./organisations-and-team.md#change-a-role-or-remove-someone).
- **Times** show in your browser's time zone.

## Organisation

**Organisation** in the menu shows the active organisation's name. Owners and administrators can
change it and choose **Rename organisation**; everyone else sees it read-only. The new name shows
everywhere from then on: to your team, in invitation and billing emails, and to contacts on your
hosted forms and their confirmation emails, on the unsubscribe page and wherever an email uses the
organisation name merge field (from the next email sent, including the rest of a campaign that is
sending). Invoices already issued keep the name they were issued with. If you switched organisation
in another tab, the rename is refused: reload the page and try again.

![The organisation's settings](../screenshots/guides/organisation-settings.png)

**Two-factor sign-in:** an owner or admin can tick **Require two-factor sign-in for everyone**,
once they use two-factor sign-in themselves. Anyone in the organisation without it then sees only
a message asking them to turn it on (with a link to their account settings) until they do. The
**Team** page shows owners and admins who has it on. API keys keep working, as they belong to the
organisation rather than to a person.

## Audit log

**Audit log** in the menu (owners and admins only) lists what happened in the organisation, newest
first: who did it, what they did, the details recorded with it and the address it came from. It
covers team and role changes, contacts deleted, imported and exported, campaigns scheduled and
sent, designs, forms, automations, API keys, sending domains and billing. A person's own account
events (signing in, changing their password or email) belong to them rather than to the
organisation, so they are not listed here.

![The audit log](../screenshots/guides/audit-log.png)

- Narrow it with **Actions** (a kind of action), **Member**, **From** and **To**. **From** and **To**
  are whole days in UTC. The filters stay in the page address, so you can bookmark or share a
  filtered view with another admin.
- **Older entries** loads the next 50.
- **Export CSV** builds a file of the entries matching the filters, in the background, for you to
  download from **Exports** (see [Imports and exports](./imports-and-exports.md#your-exports)).
  Staff entries appear in it as on the page, without their details.
- Entries marked **Mailora staff** were done by Mailora's own team, for example suspending the
  organisation or viewing it to help you. The staff member's name and notes are not shown.
- **A former member** marks something done by someone who has since left. Their name and email
  are not shown.
- **API key** marks something an integration did with one of your keys, with the key's name.
- **Not a member** marks something that came from outside the team, for example through a form,
  an unsubscribe link or the API.
- **Mailora (automatic)** marks things Mailora did by itself, such as a campaign finishing or a
  failing webhook being turned off.
- Entries are kept as long as the organisation exists.

## Two-factor sign-in

Two-factor sign-in asks for a code from an authenticator app on your phone as well as your password,
so a stolen password alone is not enough. Any authenticator app works (Google Authenticator,
Microsoft Authenticator, 1Password and others). It is optional unless your organisation requires it, and on **Your account**:

1. Enter your **Current password** and choose **Set up two-factor sign-in**.
2. In your authenticator app, add an account and type the key shown (on your phone, **Open it in
   your authenticator app** does it for you), or scan the QR code with the app.

   ![Setting up two-factor sign-in](../screenshots/guides/two-factor-setup.png)

3. Enter the 6-digit **Code from the app** and choose **Turn on**.
4. Mailora shows ten **recovery codes**, once. Save them somewhere safe, such as a password manager
   (**Copy codes** helps), then choose **I have saved them**. Each code signs you in once if you
   lose your phone.

![The recovery codes, shown once](../screenshots/guides/two-factor-recovery.png)

Turning it on signs you out everywhere else, and Mailora emails you. From then on, signing in asks
for the **Authentication code** after your password; a recovery code works in the same box. Five
wrong codes pause code checks for up to 15 minutes (an hour after repeated pauses), and Mailora
emails you, because whoever typed them knew your password; a recovery code still works meanwhile.
If you go back from the code step, only the password needs typing again.

While it is on, the card shows how many recovery codes you have left, and warns when only a few
remain. **Make new recovery codes** (with a code from the app) replaces them all; the old ones stop
working. **Turn off two-factor sign-in** needs your current password and a code or a recovery code.
Mailora emails you whenever it is turned on or off, new codes are made, or a recovery code is used
to sign in; if you did not do it, reset your password at once (that also ends any sign-in waiting
for a code), and after a recovery code was used, make new recovery codes too.

Lost your phone **and** your recovery codes? Contact whoever runs your Mailora server: once they
have checked who you are, a platform administrator can turn two-factor sign-in off for you. A
password reset does not turn it off.

## Platform administration

The people who run a Mailora server can be made **platform administrators** from the server's
command line (see [Single VPS deployment](../deployment/single-vps.md)). They sign in as usual, open
`/admin` and enter a code from an authenticator app. The portal is separate from any organisation:

- **Overview**: platform figures; **Monitoring**: the health of the server's services and queues,
  and resource use, refreshed every 15 seconds;
- **Organisations**: find an organisation, see its plan, usage, members and sending domains,
  **Assign a plan**, and **Suspend** or **Reactivate** it;
- **Users**: find a person and **Lock** or **Unlock** their account, **Sign out** their sessions, or
  **Reset two-factor** for someone who lost their phone and recovery codes (shown only for people
  who have it on; check who they are first; they are emailed);
- **Plans**: each plan's name, **Price a month (R, VAT included)**, limits and whether it is **Sold
  in the app**;
- **Settings**: whether **New accounts can sign up**, an **Announcement** shown to everyone, and
  **Maintenance mode**;
- **Audit log**: every administrator action. Changes ask for a **Reason for the change**, which is
  recorded with them.

![The code asked for before the portal opens](../screenshots/admin/code.png)

![The platform administration overview](../screenshots/admin/overview.png)

| Monitoring                                         | Server settings                                       |
| -------------------------------------------------- | ----------------------------------------------------- |
| ![Monitoring](../screenshots/admin/monitoring.png) | ![Server settings](../screenshots/admin/settings.png) |

| An organisation                                                         | Suspending it                                                          |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| ![An organisation in the portal](../screenshots/admin/organisation.png) | ![Suspending an organisation](../screenshots/admin/suspend-dialog.png) |

| Plans                                                | The administrators' audit log                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------- |
| ![Editing the plans](../screenshots/admin/plans.png) | ![The administrators' audit log](../screenshots/admin/audit.png) |
