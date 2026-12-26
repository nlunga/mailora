# Settings

Mailora has no single settings page. Each setting lives with the part of Mailora it affects:

| To change                                        | Go to                                                                   |
| ------------------------------------------------ | ----------------------------------------------------------------------- |
| Who is in the organisation, and their roles      | [Team](./organisations-and-team.md)                                     |
| Plan, card, billing details and invoices         | [Billing](./billing.md)                                                 |
| Sending domains (DKIM, SPF, DMARC)               | [Deliverability](./deliverability.md#sending-domains)                   |
| API keys and webhooks                            | [Integrations](./integrations.md)                                       |
| Custom fields and tags                           | [Contacts → Fields & tags](./audiences-and-contacts.md#fields-and-tags) |
| Double opt-in for an audience                    | [Audiences](./audiences-and-contacts.md#audiences)                      |
| Brand colours, fonts and logo                    | [Brand kits](./brand-kits.md)                                           |
| Sender name, address and tracking for a campaign | The campaign's **Details** ([Campaigns](./campaigns.md))                |

## Your account

- **Password:** use **Forgot password?** on the sign-in page to set a new one. Doing so signs you out
  everywhere else.
- **Organisations:** switch or create one with the switcher at the top of the menu; leave one from
  [Team](./organisations-and-team.md#change-a-role-or-remove-someone).
- **Times** show in your browser's time zone.

Not available yet: changing your name, email address or password while signed in, renaming an
organisation, and two-factor sign-in for ordinary accounts.

## Platform administration

The people who run a Mailora server can be made **platform administrators** from the server's
command line (see [Single VPS deployment](../deployment/single-vps.md)). They sign in as usual, open
`/admin` and enter a code from an authenticator app. The portal is separate from any organisation:

- **Overview**: platform figures; **Monitoring**: the health of the server's services and queues,
  and resource use, refreshed every 15 seconds;
- **Organisations**: find an organisation, see its plan, usage, members and sending domains,
  **Assign a plan**, and **Suspend** or **Reactivate** it;
- **Users**: find a person and **Lock** or **Unlock** their account;
- **Plans**: each plan's name, **Price a month (R, VAT included)**, limits and whether it is **Sold
  in the app**;
- **Settings**: whether **New accounts can sign up**, an **Announcement** shown to everyone, and
  **Maintenance mode**;
- **Audit log**: every administrator action. Changes ask for a **Reason for the change**, which is
  recorded with them.

![The platform administration overview](../screenshots/admin/overview.png)

| Monitoring                                         | Server settings                                       |
| -------------------------------------------------- | ----------------------------------------------------- |
| ![Monitoring](../screenshots/admin/monitoring.png) | ![Server settings](../screenshots/admin/settings.png) |
