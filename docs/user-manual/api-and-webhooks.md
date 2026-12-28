# Using the API and webhooks

For the developer who connects your shop, website or other system to Mailora. Create the key and the
webhook under [Integrations](./integrations.md) first.

In the examples, replace `https://mailora.example.com` with the address where you use Mailora.

## Make a request

Send the key in the `Authorization` header:

```bash
curl "https://mailora.example.com/api/v1/contacts?limit=10" \
  -H "Authorization: Bearer $MAILORA_API_KEY"
```

- **Every request and answer** is described at `/api/v1/openapi.json` on the same address, in the OpenAPI
  3.1 format. Open it in a tool such as Postman or Swagger Editor to browse it and try requests.
- **Access:** a key can do only what was ticked when it was made. Anything else is refused with 403.
- **Speed:** up to 120 requests a minute for each key. Beyond that the answer is 429, and its
  `Retry-After` header says how many seconds to wait.
- **The same rules as in the app:** someone who unsubscribed is not subscribed again by an API request.

Keep the key on your server. A key in a web page or a mobile app can be read by anyone who uses it.

## Send a transactional email

Start the [transactional email](./campaigns.md#transactional-emails) in Mailora. Its page shows the exact
request to copy, with its own address and data fields. Add an `idempotencyKey`, such as the order number:
if your system repeats a request after a lost connection, the email is still sent only once.

## Receive a webhook

Mailora sends a `POST` request with JSON to your address:

```json
{ "id": "…", "type": "contact.subscribed", "createdAt": "…", "organisationId": "…", "data": {} }
```

- **Answer quickly** with any 2xx status, within 5 seconds, and do slow work afterwards. Redirects are not
  followed.
- **Expect repeats.** The same event can arrive more than once. Its `Idempotency-Key` header stays the
  same, so remember the ones you have handled.
- **After a failure** Mailora tries again after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours and
  24 hours. After 50 failures in a row the webhook is switched off, and you can switch it on again under
  **Integrations**.

## Check that a webhook came from Mailora

Anyone can send a request to your address, so check the signature before you trust one:

```text
Mailora-Signature: t=1767225600,v1=5f8e…
```

`v1` is the HMAC-SHA256, in hexadecimal, of the time `t`, a full stop and the body exactly as received,
made with your signing secret. Refuse a message whose `t` is more than five minutes old. In Node.js:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
  return (
    fresh &&
    expected.length === parts.v1.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1))
  );
}
```

Use the raw body, before any JSON parsing: reading and writing the JSON again can change it.
