import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import {
  ORGANISATION_ROLES,
  ROLE_LABELS,
  canAssignRole,
  createInvitationSchema,
  type InvitationSummary,
  type MemberSummary,
  type OrganisationRole,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useCan, useSession } from '../auth/session';
import {
  useChangeRole,
  useInvitations,
  useInvite,
  useLeaveOrganisation,
  useMembers,
  useRemoveMember,
  useResendInvitation,
  useRevokeInvitation,
} from './team-api';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function roleOptions(actorRole: OrganisationRole) {
  return ORGANISATION_ROLES.filter((r) => canAssignRole(actorRole, r)).map((r) => ({
    value: r,
    label: ROLE_LABELS[r],
  }));
}

export default function TeamPage() {
  const me = useSession();
  const active = me.activeOrganisation;
  const canManage = useCan('members:manage');
  const canRead = useCan('members:read');
  const members = useMembers(active?.id);
  const invitations = useInvitations(active?.id, canRead);

  if (!active) {
    return <PageHeader title="Team" description="Join or create an organisation first." />;
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Team" description={`People with access to ${active.name}.`} />

      {canManage &&
        (me.user.emailVerified ? (
          <InviteForm organisationId={active.id} actorRole={active.role} />
        ) : (
          <Alert tone="warning">
            Verify your email address to invite teammates. Use the link we sent to{' '}
            <strong>{me.user.email}</strong>, or resend it from the banner above.
          </Alert>
        ))}

      {invitations.data && invitations.data.length > 0 && (
        <PendingInvitations
          organisationId={active.id}
          invitations={invitations.data}
          canManage={canManage}
        />
      )}

      {members.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading team members" />
        </div>
      )}
      {members.isError && (
        <Alert tone="danger">
          <div className="flex items-center justify-between gap-4">
            <span>{members.error.message}</span>
            <Button size="sm" variant="secondary" onClick={() => void members.refetch()}>
              Retry
            </Button>
          </div>
        </Alert>
      )}
      {members.data && (
        <MembersTable
          organisationId={active.id}
          members={members.data.members}
          actorRole={active.role}
          canManage={canManage}
        />
      )}
      {members.hasNextPage && (
        <div className="text-center">
          <Button
            variant="secondary"
            size="sm"
            loading={members.isFetchingNextPage}
            onClick={() => void members.fetchNextPage()}
          >
            Load more members
          </Button>
        </div>
      )}
    </div>
  );
}

function InviteForm({
  organisationId,
  actorRole,
}: {
  organisationId: string;
  actorRole: OrganisationRole;
}) {
  const invite = useInvite(organisationId);
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const parsed = createInvitationSchema.safeParse({
      email: form.get('email'),
      role: form.get('role'),
    });
    setSentTo(null);
    if (!parsed.success) {
      setFields(zodFieldErrors(parsed.error));
      return;
    }
    setFields({});
    setMessage(null);
    try {
      await invite.mutateAsync(parsed.data);
      setSentTo(parsed.data.email);
      (formElement.elements.namedItem('email') as HTMLInputElement).value = '';
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Invite a teammate</h2>
      <p className="mt-1 text-sm text-ink-500">
        They'll get an email with a link to join. Invitations expire after 7 days.
      </p>
      <form noValidate onSubmit={onSubmit} className="mt-4 flex flex-col gap-3">
        {message && <Alert tone="danger">{message}</Alert>}
        {sentTo && <Alert tone="success">Invitation sent to {sentTo}.</Alert>}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <TextField
            label="Email address"
            name="email"
            type="email"
            autoComplete="off"
            required
            error={fields.email}
            className="sm:flex-1"
          />
          <SelectField
            label="Role"
            name="role"
            defaultValue="read_only"
            options={roleOptions(actorRole)}
            error={fields.role}
            className="sm:w-52"
          />
          <Button type="submit" loading={invite.isPending} className="sm:mt-7">
            Send invitation
          </Button>
        </div>
      </form>
    </Card>
  );
}

function PendingInvitations({
  organisationId,
  invitations,
  canManage,
}: {
  organisationId: string;
  invitations: InvitationSummary[];
  canManage: boolean;
}) {
  const resend = useResendInvitation(organisationId);
  const revoke = useRevokeInvitation(organisationId);
  const error = resend.error ?? revoke.error;

  return (
    <Card className="overflow-hidden">
      <h2 className="border-b border-ink-200 px-5 py-3 text-sm font-semibold text-ink-900">
        Pending invitations
      </h2>
      {error && (
        <div className="px-5 pt-3">
          <Alert tone="danger">{error.message}</Alert>
        </div>
      )}
      <ul className="divide-y divide-ink-100">
        {invitations.map((inv) => (
          <li
            key={inv.id}
            className="flex flex-col gap-2 px-5 py-3.5 text-sm sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0">
              <p className="truncate font-medium text-ink-900">{inv.email}</p>
              <p className="text-ink-500">
                {ROLE_LABELS[inv.role]}
                {inv.invitedByName && ` · invited by ${inv.invitedByName}`} ·{' '}
                {inv.expired ? (
                  <Badge tone="warning">Expired</Badge>
                ) : (
                  `expires ${dateFormat.format(new Date(inv.expiresAt))}`
                )}
              </p>
            </div>
            {canManage && (
              <div className="flex shrink-0 gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  loading={resend.isPending && resend.variables === inv.id}
                  onClick={() => resend.mutate(inv.id)}
                  aria-label={`Resend invitation to ${inv.email}`}
                >
                  {resend.isSuccess && resend.variables === inv.id ? 'Sent' : 'Resend'}
                </Button>
                <ConfirmButton
                  size="sm"
                  confirmLabel="Confirm revoke"
                  loading={revoke.isPending && revoke.variables === inv.id}
                  onConfirm={() => revoke.mutate(inv.id)}
                  aria-label={`Revoke invitation to ${inv.email}`}
                >
                  Revoke
                </ConfirmButton>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function MembersTable({
  organisationId,
  members,
  actorRole,
  canManage,
}: {
  organisationId: string;
  members: MemberSummary[];
  actorRole: OrganisationRole;
  canManage: boolean;
}) {
  const me = useSession();
  const navigate = useNavigate();
  const changeRole = useChangeRole(organisationId);
  const remove = useRemoveMember(organisationId);
  const leave = useLeaveOrganisation();
  const error = changeRole.error ?? remove.error ?? leave.error;
  const options = roleOptions(actorRole);

  return (
    <Card className="overflow-hidden">
      {error && (
        <div className="px-5 pt-3">
          <Alert tone="danger">{error.message}</Alert>
        </div>
      )}
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Team members</caption>
        <thead className="border-b border-ink-200 bg-ink-50 text-xs font-medium tracking-wide text-ink-500 uppercase">
          <tr>
            <th scope="col" className="px-5 py-3">
              Name
            </th>
            <th scope="col" className="px-5 py-3">
              Role
            </th>
            <th scope="col" className="hidden px-5 py-3 md:table-cell">
              Joined
            </th>
            <th scope="col" className="hidden px-5 py-3 sm:table-cell">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ink-100">
          {members.map((m) => {
            const isMe = m.userId === me.user.id;
            const editable = canManage && !isMe && (m.role !== 'owner' || actorRole === 'owner');
            const action = isMe
              ? members.length > 1 && (
                  <ConfirmButton
                    size="sm"
                    confirmLabel="Confirm leave"
                    loading={leave.isPending}
                    onConfirm={() =>
                      leave.mutate(m.userId, {
                        onSuccess: () => navigate('/app', { replace: true }),
                      })
                    }
                  >
                    Leave
                  </ConfirmButton>
                )
              : editable && (
                  <ConfirmButton
                    size="sm"
                    confirmLabel="Confirm remove"
                    loading={remove.isPending && remove.variables === m.userId}
                    onConfirm={() => remove.mutate(m.userId)}
                    aria-label={`Remove ${m.name}`}
                  >
                    Remove
                  </ConfirmButton>
                );
            return (
              <tr key={m.userId}>
                <td className="px-5 py-3.5">
                  <p className="font-medium text-ink-900">
                    {m.name}
                    {isMe && <span className="ml-1.5 text-ink-400">(you)</span>}
                  </p>
                  <p className="break-all text-ink-500">{m.email}</p>
                  {/* Who would be asked to set it up if it were required (AUD-400). */}
                  {m.mfaEnabled !== null && (
                    <p className="mt-1 text-xs text-ink-500">
                      {m.mfaEnabled ? 'Two-factor sign-in on' : 'Two-factor sign-in off'}
                    </p>
                  )}
                </td>
                <td className="px-5 py-3.5">
                  <div className="flex flex-col items-start gap-2">
                    {editable ? (
                      <SelectField
                        label={`Role for ${m.name}`}
                        hideLabel
                        value={m.role}
                        options={options}
                        disabled={changeRole.isPending}
                        onChange={(e) =>
                          changeRole.mutate({
                            userId: m.userId,
                            role: e.target.value as OrganisationRole,
                          })
                        }
                        className="w-44"
                      />
                    ) : (
                      <Badge tone={m.role === 'owner' ? 'brand' : 'neutral'}>
                        {ROLE_LABELS[m.role]}
                      </Badge>
                    )}
                    {/* On small screens the actions column is hidden; show them here. */}
                    {action && <div className="-ml-3 sm:hidden">{action}</div>}
                  </div>
                </td>
                <td className="hidden px-5 py-3.5 text-ink-600 md:table-cell">
                  {dateFormat.format(new Date(m.joinedAt))}
                </td>
                <td className="hidden px-5 py-3.5 text-right sm:table-cell">{action}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {members.length === 1 && (
        <p className="border-t border-ink-100 bg-ink-50/60 px-5 py-3 text-sm text-ink-500">
          You're the only member so far.
          {canManage && ' Invite teammates above to collaborate.'}
        </p>
      )}
    </Card>
  );
}
