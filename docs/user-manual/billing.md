# Billing

**Billing** shows your organisation's plan, what it has used, its invoices and billing details.
Prices are monthly, in South African rand, and paid by card through Paystack.

_Owners change the plan and billing details; administrators can view them._

![Billing on the Free plan](../screenshots/billing/billing-free.png)

## Plans and usage

**Usage** shows each limit of your plan against what you use: contacts, emails this month, users
(members and pending invitations), audiences, automations, integrations (API keys and webhooks) and
API requests this month. Monthly counts start again on the first of each month.

**Plans** lists the plans and their limits. The figures in the screenshots are the plans a new server
starts with; your server's operator can change them. **Enterprise** is arranged directly.

When you reach a limit:

- adding more contacts, users, audiences, automations or integrations is refused, with a message
  naming the limit;
- a campaign that would send more emails than are left this month cannot be sent, and one that runs
  out part-way pauses. It carries on next month, or straight away after an upgrade;
- nothing is ever deleted.

## Change your plan

1. Choose **Choose …** (or **Upgrade to …**) on a plan. You go to Paystack to pay.
2. When the payment is confirmed, Mailora shows **Payment received** and the new plan applies at once.
   An upgrade is paid in full from today; the old plan stops renewing.
3. For a cheaper paid plan, choose **Switch at period end**, then confirm: it takes effect when the
   paid month ends. **Move to Free** works the same way.

![Billing on a paid plan](../screenshots/billing/billing-subscribed.png)

- **Update card** changes the card used for renewals.
- **Cancel plan** keeps the plan until the end of the paid month, then the Free plan's limits apply.
  **Keep my plan** undoes it before then.
- If a renewal payment fails, a notice appears at the top of every page. Update the card to keep the
  plan.

## Billing details and invoices

**Billing details** (**Registered name**, **VAT number**, **Address**, **Billing email**) appear on
invoices issued from then on. Billing emails go to the owners and, if set, the billing email.

**Billing history** lists invoices. Open one to view it, and choose **Print or save as PDF**.

![An invoice](../screenshots/billing/invoice.png)
