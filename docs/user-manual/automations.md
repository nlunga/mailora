# Automations

An automation sends emails and takes actions for each contact on their own schedule: a welcome
series when someone subscribes, a reminder after an abandoned cart, a birthday email.

![The automations list](../screenshots/automations/automations-list.png)

[Welcome new subscribers automatically](../tutorials/welcome-automation.md) builds one step by step.

**Automation or campaign?** A campaign goes to many people at one moment that you choose. An automation goes
to one person at the moment that suits them. News belongs in a campaign; anything that depends on what
someone did, or when they joined, belongs in an automation.

## Create an automation

_Marketing managers, administrators and owners._

1. Go to **Automations** and choose **New automation**.
2. Give it a **Name** (only your team sees it) and choose its **Audience**. Only people subscribed to
   that audience go through it, and anyone who unsubscribes leaves it.
3. Choose **Create automation**. The workflow opens with its trigger.

## The trigger: what starts it

Select the trigger at the top of the workflow and choose when a contact **Starts when a contact**:

| Trigger                                  | Notes                                                                                                                                        |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Subscribes to the audience**           | By hand, through a form or the API. Imports start it only if you tick **Include contacts added by imports**                                  |
| **Gets a tag**                           | When the chosen tag is added                                                                                                                 |
| **Has a field changed**                  | When the chosen field changes                                                                                                                |
| **Reaches a date**                       | A date field, such as a birthday, with days before or after; **Every year (birthdays, anniversaries)** to repeat. Checked once a day, in UTC |
| **Opens or clicks a campaign**           | The chosen campaign                                                                                                                          |
| **Submits a form**                       | The chosen [form](./forms.md)                                                                                                                |
| **Places an order**, **Abandons a cart** | Events from your shop, sent through the [API](./integrations.md)                                                                             |

![The trigger's settings](../screenshots/guides/automation-2-trigger.png)

**Can a contact go through it again?** **No, once only** (or once a year for yearly dates), or **Yes,
at most once a day, after finishing**.

## Steps

Choose **+** between steps to add one:

| Step                                          | What it does                                                                                                                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Send email**                                | Sends an email. **Design the email** opens it in the builder                                                                                                                      |
| **Wait**                                      | Waits a number of minutes, hours or days (up to 365)                                                                                                                              |
| **If / else**                                 | Splits the path: **Whether they opened or clicked an email** sent earlier in this automation, or **What we know about the contact** (a condition as in [segments](./segments.md)) |
| **Add tag**, **Remove tag**                   | Changes the contact's tags                                                                                                                                                        |
| **Update contact**                            | Sets a field (leave empty to clear it)                                                                                                                                            |
| **Add to audience**, **Remove from audience** | Changes their subscriptions                                                                                                                                                       |
| **Webhook**                                   | Sends the contact's details to another system's address, signed with a secret                                                                                                     |

![Adding a step](../screenshots/guides/automation-3-add-step.png)

Select a step to edit it in the panel on the right. Problems, such as an email without a subject or
a sender at an unverified domain, are marked on the step.

![Editing a step](../screenshots/automations/automation-step.png)

An **If / else** step has a **Yes** and a **No** side, each with its own steps:

![An If / else step](../screenshots/guides/automation-6-condition.png)

An automation can have up to 60 steps.

## Publish

Changes are saved with **Save** (or thrown away with **Discard**). Nothing reaches contacts until you
**Publish**:

- **Publish** makes a draft live (**Active**).
- Later edits show **Unpublished changes** until you choose **Publish changes**. Contacts already in
  the automation carry on with the new version; anyone on a step you removed leaves the automation.
- **Pause** stops it: nobody enters, and contacts in progress wait where they are. **Resume**
  continues; steps that fell due meanwhile run then.

![A live automation](../screenshots/automations/automation-editor.png)

## History

The **History** tab lists everyone who went through the automation, with their status (**In
progress**, **Waiting**, **Completed**, **Left early**, **Failed**, **Cancelled**). **Show** filters it.
**Steps** shows each step a contact took and when; **Stop** takes one contact out. Step details are
kept for 90 days after a contact finishes; the totals on each step stay.

![An automation's history](../screenshots/automations/automation-history.png)
