# Platform administration

_For the people who run a Mailora server. This page is not part of the help inside the app._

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
