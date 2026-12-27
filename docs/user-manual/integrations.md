# Integrations

**Integrations** connects your shop, CRM or other tools to Mailora with API keys (your systems call
Mailora) and webhooks (Mailora tells your systems).

_Administrators and owners manage integrations; marketing managers and analysts can view them._

![Integrations](../screenshots/integrations/integrations.png)

## API keys

1. Choose **New API key**, give it a name (such as "Online shop") and tick only the access it needs:

   | Access (as shown)                             | Scope                |
   | --------------------------------------------- | -------------------- |
   | **Read contacts, audiences, tags and fields** | `contacts:read`      |
   | **Create, change and delete contacts**        | `contacts:write`     |
   | **Read campaigns and their results**          | `campaigns:read`     |
   | **Send orders and abandoned carts**           | `events:write`       |
   | **Send transactional emails**                 | `transactional:send` |

   `contacts:write` includes deleting contacts permanently: give it only to systems that need it.
   `transactional:send` sends your started
   [transactional emails](./campaigns.md#transactional-emails) to any address.

2. Copy the key now: it is shown only once. Store it in your system's secret settings, never in a
   website's code.

![A new API key, shown once](../screenshots/integrations/new-api-key.png)

Keys act for the organisation, so they keep working when the person who made them leaves. The list
shows when each was last used; **Revoke** stops one at once. **API requests** lists the last 30 days
of requests (tick **Errors only** to find problems); their contents are never kept.

How to call the API: [API reference](../technical/api-reference.md#public-api-v1) and
[API overview](../technical/api.md#public-api-v1).

## Webhooks

A webhook sends a message to your system's address when something happens in Mailora.

1. Choose **New webhook**, enter the **Address** (it must start with `https://`) and choose the
   events:
   `contact.created`, `contact.updated`, `contact.deleted`, `contact.subscribed`,
   `contact.unsubscribed`, `email.bounced`, `email.complained`, `form.submitted`, `campaign.sent`,
   `order.placed`, `cart.abandoned`.
2. Copy the **Signing secret**, shown once. Your system uses it to check each message really came from
   Mailora (see [Webhooks](../technical/webhooks.md)).

Open a webhook to see its recent **Delivery** attempts (kept for 30 days), with the response your
system gave. When you delete a contact, their details are erased from earlier deliveries (an
order's items and total stay); the **contact deleted** event itself still tells your system the
address, then is erased once delivered. Failed
deliveries are retried six times over about a day and a half. **Send test** sends a `ping` event; **Make a new secret**
replaces the secret (the old one stops working); **Delete webhook** removes it.

![A webhook and its deliveries](../screenshots/integrations/webhook-detail.png)

API keys and webhooks together count against your plan's integrations limit; API requests count
against its monthly request allowance (see [Billing](./billing.md)).
