# Welcome new subscribers automatically

You will build a series that greets everyone who subscribes, waits three days, and then marks the people
who opened the email. It runs day and night for each person separately.

```mermaid
flowchart TD
  A[Someone subscribes] --> B[Send the welcome email]
  B --> C[Wait 3 days]
  C --> D{Opened it?}
  D -- Yes --> E[Add the tag Engaged]
  D -- No --> F[End]
```

**You need:** an audience, a [verified sending domain](../campaign-guide/sending-domain.md), a tag called
_Engaged_ (**Contacts → Fields & tags**), and the role of marketing manager, administrator or owner.

## 1. Create it

Go to **Automations** and choose **New automation**. Name it and choose the **Audience**. Only people
subscribed to that audience take part, and anyone who unsubscribes leaves the automation at once.

![The new automation window](../screenshots/guides/automation-1-new.png)

## 2. Look at the trigger

The box at the top is the **trigger**: what makes a contact start. Click it to see its settings.

![The trigger's settings](../screenshots/guides/automation-2-trigger.png)

- **Starts when a contact** is **Subscribes to the audience** here. Other triggers start on a tag, a date
  such as a birthday, a form, a click in a campaign, or an order.
- **Include contacts added by imports** is off. Leave it off: otherwise an import of 2,000 old customers
  sends 2,000 welcomes.
- **Can a contact go through it again?** For a welcome, **No, once only**.

## 3. Add the email

Choose **+** under the trigger, then **Send email**.

![The list of steps](../screenshots/guides/automation-3-add-step.png)

Fill in the subject and the sender, then choose **Save email settings**.

![The email step's settings](../screenshots/guides/automation-4-email.png)

**Design the email** opens it in the [builder](./design-an-email.md). A good welcome says thank you, says
what will come and how often, and has one thing to do. **Send a test to me** shows you the result.

A red **problem** label on a step means that something is still missing. Click the step to read what.

## 4. Wait a few days

Choose **+** under the email, then **Wait**, and set 3 days. The wait counts for each person from the moment
they reach the step.

![A wait of three days](../screenshots/guides/automation-5-wait.png)

## 5. Split the path

Choose **+** under the wait, then **If / else**. Under **Check**, choose **Whether they opened or clicked an
email**, then the email. The path now has a **Yes** and a **No** side.

![The condition's settings](../screenshots/guides/automation-6-condition.png)

Under **Yes**, add the step **Add tag** and choose _Engaged_. You could put a second email under **No**, with
another subject. A side without steps simply ends.

> [!TIP]
> Opens are estimates, because some mail apps open every email. When a decision matters, check for a
> **click** instead.

## 6. Publish

Choose **Save**. When the panel says **Ready to publish**, choose **Publish**.

![The finished automation, ready to publish](../screenshots/guides/automation-7-publish.png)

From this moment, everyone who subscribes goes through it. People who subscribed earlier do not: an
automation never looks back.

## 7. Watch it work

Subscribe with an address of your own, for example through [your form](./sign-up-form.md). Then:

- the number on each step shows how many people are there now;
- **History** lists each person, and **Steps** shows what happened to them and when.

![The history of an automation](../screenshots/automations/automation-history.png)

You can change a live automation. Your changes are kept aside as **Unpublished changes** until you choose
**Publish changes**. **Pause** holds everyone where they are.

## More ideas

| Automation     | Trigger                        | Steps                                                     |
| -------------- | ------------------------------ | --------------------------------------------------------- |
| Birthday       | **Reaches a date**, every year | Send an offer                                             |
| Abandoned cart | **Abandons a cart**            | Wait 1 hour → send a reminder                             |
| After an order | **Places an order**            | Wait 14 days → ask how it was                             |
| Event reminder | **Submits a form**             | Send the details → wait → send a reminder                 |
| Tidy your list | **Subscribes**                 | Wait 180 days → no opens? → ask whether they want to stay |

Orders and carts come from your shop through [Integrations](../user-manual/integrations.md).

## Next

- Reference: [Automations](../user-manual/automations.md)
