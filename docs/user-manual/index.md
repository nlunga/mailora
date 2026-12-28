# User manual

How to use Mailora, screen by screen: what each part does, when to use it and what to watch for.
Would you rather follow an example from start to finish? See the [tutorials](../tutorials/index.md).
Words you do not know are in the [glossary](../tutorials/glossary.md), and common problems in
[questions and answers](../tutorials/faq.md). Choose any picture to see it full size.

Every screenshot is from the real application, captured with
test data by `npm run e2e:screenshots`. The test environment has no real DNS, so where a screenshot
shows a verified sending domain, the test recorded the DNS check as passed.

New to Mailora? Start with [Getting started](./getting-started.md), then follow the
[campaign setup guide](../campaign-guide/index.md) to send your first campaign.

| Area               | Pages                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Your account       | [Getting started](./getting-started.md) · [Organisations and team](./organisations-and-team.md) · [Settings](./settings.md)                                         |
| Your contacts      | [Audiences and contacts](./audiences-and-contacts.md) · [Imports and exports](./imports-and-exports.md) · [Segments](./segments.md)                                 |
| Your emails        | [Email builder](./email-builder.md) · [Templates and reusable content](./templates-and-reusable-content.md) · [Brand kits](./brand-kits.md) · [Images](./images.md) |
| Sending            | [Campaigns](./campaigns.md) · [Test emails and scheduling](./test-emails-and-scheduling.md) · [Automations](./automations.md)                                       |
| Growing your list  | [Forms](./forms.md)                                                                                                                                                 |
| Results            | [Analytics](./analytics.md) · [Deliverability](./deliverability.md)                                                                                                 |
| Connecting systems | [Integrations](./integrations.md)                                                                                                                                   |
| Your plan          | [Billing](./billing.md)                                                                                                                                             |

## What each role can do

What you see depends on your role in the organisation. Buttons you cannot use are hidden.

| Role               | Typically                                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Organisation Owner | Everything, including billing and the team                                                                                                    |
| Administrator      | Everything except changing the plan or deleting the organisation                                                                              |
| Marketing Manager  | Everything a Campaign Manager can do, plus contacts, imports, exports, segments, automations and forms                                        |
| Campaign Manager   | Email designs, templates and campaigns, including sending                                                                                     |
| Designer           | Email designs, templates and brand kits                                                                                                       |
| Analyst            | Reading contacts, emails, campaigns, automations, reports, deliverability and integrations; exporting contacts (not billing or the audit log) |
| Read-only User     | Reading contacts, emails, campaigns, automations, reports and deliverability                                                                  |

The full permissions table is in the [API reference](../technical/api-reference.md#roles-and-permissions).
