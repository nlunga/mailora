/**
 * Platform email templates. Plain inline-styled HTML (no external assets) plus
 * a text alternative. Every interpolated value is HTML-escaped.
 */

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout(input: {
  preheader: string;
  heading: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footnote: string;
}): string {
  const p = (html: string) =>
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#45423c">${html}</p>`;
  const button = input.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="border-radius:8px;background:#1a1917">
<a href="${escapeHtml(input.action.url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${escapeHtml(input.action.label)}</a>
</td></tr></table>
${p(`Or paste this link into your browser:<br><a href="${escapeHtml(input.action.url)}" style="color:#a8330a;word-break:break-all">${escapeHtml(input.action.url)}</a>`)}`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.heading)}</title></head>
<body style="margin:0;padding:0;background:#f4f2ee;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e3dfd8;border-radius:12px">
<tr><td style="padding:32px">
<p style="margin:0 0 24px;font-size:17px;font-weight:700;color:#1a1917">Mailora</p>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#1a1917">${escapeHtml(input.heading)}</h1>
${input.paragraphs.map(p).join('\n')}
${button}
<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#6b675f">${input.footnote}</p>
</td></tr></table>
</td></tr></table>
</body></html>`;
}

export function verifyEmailTemplate(input: {
  name: string;
  url: string;
  validHours: number;
}): RenderedEmail {
  const subject = 'Verify your email address';
  return {
    subject,
    text: `Hi ${input.name},\n\nConfirm your email address for Mailora by opening this link:\n\n${input.url}\n\nThe link expires in ${input.validHours} hours. If you did not create a Mailora account, you can ignore this email.\n`,
    html: layout({
      preheader: 'Confirm your email address to finish setting up Mailora.',
      heading: subject,
      paragraphs: [
        `Hi ${escapeHtml(input.name)},`,
        'Confirm your email address to finish setting up your Mailora account.',
      ],
      action: { label: 'Verify email address', url: input.url },
      footnote: `This link expires in ${input.validHours} hours. If you did not create a Mailora account, you can ignore this email.`,
    }),
  };
}

export function passwordResetTemplate(input: {
  name: string;
  url: string;
  validMinutes: number;
}): RenderedEmail {
  const subject = 'Reset your Mailora password';
  return {
    subject,
    text: `Hi ${input.name},\n\nSomeone asked to reset the password for your Mailora account. To choose a new password, open this link:\n\n${input.url}\n\nThe link expires in ${input.validMinutes} minutes and can be used once. If you did not ask for this, ignore this email; your password will not change.\n`,
    html: layout({
      preheader: 'Use this link to choose a new password.',
      heading: subject,
      paragraphs: [
        `Hi ${escapeHtml(input.name)},`,
        'Someone asked to reset the password for your Mailora account. Use the button below to choose a new one.',
      ],
      action: { label: 'Choose a new password', url: input.url },
      footnote: `This link expires in ${input.validMinutes} minutes and can be used once. If you did not ask for this, ignore this email; your password will not change.`,
    }),
  };
}

export function passwordChangedTemplate(input: {
  name: string;
  resetUrl: string;
  /** Changed while signed in: that session stays; reset by email: every session ends. */
  signedOut?: 'all' | 'others';
}): RenderedEmail {
  const subject = 'Your Mailora password was changed';
  const sessions =
    input.signedOut === 'others'
      ? 'and your other sessions were signed out'
      : 'and all your sessions were signed out';
  return {
    subject,
    text: `Hi ${input.name},\n\nThe password for your Mailora account was just changed, ${sessions}.\n\nIf this wasn't you, reset your password now: ${input.resetUrl}\n`,
    html: layout({
      preheader: `Your password was changed, ${sessions}.`,
      heading: subject,
      paragraphs: [
        `Hi ${escapeHtml(input.name)},`,
        `The password for your Mailora account was just changed, ${sessions}.`,
        `If this wasn't you, <a href="${escapeHtml(input.resetUrl)}" style="color:#a8330a">reset your password now</a>.`,
      ],
      footnote: 'You are receiving this security notice because of a change to your account.',
    }),
  };
}

/** To the new address: confirming it changes the account's email (slice 22a). */
export function emailChangeTemplate(input: {
  name: string;
  newEmail: string;
  url: string;
  validHours: number;
}): RenderedEmail {
  const subject = 'Confirm your new email address';
  return {
    subject,
    text: `Hi ${input.name},\n\nYou asked to use ${input.newEmail} for your Mailora account. Confirm it by opening this link:\n\n${input.url}\n\nThe link expires in ${input.validHours} hours. Until then you keep signing in with your current address. If you did not ask for this, ignore this email: nothing changes.\n`,
    html: layout({
      preheader: 'Confirm this address to start using it for Mailora.',
      heading: subject,
      paragraphs: [
        `Hi ${escapeHtml(input.name)},`,
        `You asked to use <strong>${escapeHtml(input.newEmail)}</strong> for your Mailora account. Until you confirm it, you keep signing in with your current address.`,
      ],
      action: { label: 'Confirm new address', url: input.url },
      footnote: `This link expires in ${input.validHours} hours. If you did not ask for this, ignore this email: nothing changes.`,
    }),
  };
}

/**
 * To the current address as soon as a change is requested: a password reset
 * cancels the change, so the owner can stop a takeover (AUD-389).
 */
export function emailChangeRequestedTemplate(input: {
  name: string;
  newEmail: string;
  resetUrl: string;
}): RenderedEmail {
  const subject = 'Someone asked to change your Mailora email address';
  return {
    subject,
    text: `Hi ${input.name},\n\nSomeone signed in to your Mailora account asked to move it to ${input.newEmail}. Nothing changes until a link sent to that address is opened.\n\nIf this was you, there is nothing to do. If it wasn't, reset your password now: that cancels the change and signs everyone out. ${input.resetUrl}\n`,
    html: layout({
      preheader: 'Nothing changes until the new address confirms it.',
      heading: subject,
      paragraphs: [
        `Hi ${escapeHtml(input.name)},`,
        `Someone signed in to your Mailora account asked to move it to <strong>${escapeHtml(input.newEmail)}</strong>. Nothing changes until a link sent to that address is opened.`,
        "If this was you, there is nothing to do. If it wasn't, reset your password now: that cancels the change and signs everyone out.",
      ],
      action: { label: 'Reset my password', url: input.resetUrl },
      footnote: 'You are receiving this security notice because of a change to your account.',
    }),
  };
}

/**
 * To a requested address that another account already uses, instead of a
 * link. The request stays pending until it expires, as an unconfirmed one
 * does, so the requester cannot tell the two apart (AUD-392).
 */
export function emailChangeTakenTemplate(input: { signInUrl: string }): RenderedEmail {
  const subject = 'This address already has a Mailora account';
  return {
    subject,
    text: `Someone asked to move a Mailora account to this email address. This address already belongs to a Mailora account, so nothing changed.\n\nIf it was you, sign in with this address instead: ${input.signInUrl}\n\nIf not, you can ignore this email.\n`,
    html: layout({
      preheader: 'Nothing changed: this address already has an account.',
      heading: subject,
      paragraphs: [
        'Someone asked to move a Mailora account to this email address. This address already belongs to a Mailora account, so nothing changed.',
        `If it was you, <a href="${escapeHtml(input.signInUrl)}" style="color:#a8330a">sign in with this address</a> instead.`,
      ],
      footnote: 'If this was not you, you can ignore this email.',
    }),
  };
}

/**
 * To the previous address once the change is confirmed, with a link that puts
 * the address back and signs everyone out (AUD-387).
 */
export function emailChangedTemplate(input: {
  name: string;
  newEmail: string;
  undoUrl: string;
  validDays: number;
}): RenderedEmail {
  const subject = 'Your Mailora email address was changed';
  return {
    subject,
    text: `Hi ${input.name},\n\nThe email address for your Mailora account was changed to ${input.newEmail}. Sign-in, password reset and account emails now go there.\n\nIf this wasn't you, put this address back and sign everyone out (the link works for ${input.validDays} days):\n\n${input.undoUrl}\n\nThen choose a new password from the link we send here, and tell whoever runs this Mailora service.\n`,
    html: layout({
      preheader: 'Sign-in and account emails now go to the new address.',
      heading: subject,
      paragraphs: [
        `Hi ${escapeHtml(input.name)},`,
        `The email address for your Mailora account was changed to <strong>${escapeHtml(input.newEmail)}</strong>. Sign-in, password reset and account emails now go there.`,
        `If this wasn't you, put this address back and sign everyone out. The link works for ${input.validDays} days; then choose a new password from the link we send here, and tell whoever runs this Mailora service.`,
      ],
      action: { label: 'This wasn’t me: undo the change', url: input.undoUrl },
      footnote: 'You are receiving this security notice at your previous address.',
    }),
  };
}

export function invitationTemplate(input: {
  inviterName: string;
  organisationName: string;
  roleLabel: string;
  url: string;
  validDays: number;
}): RenderedEmail {
  const subject = `${input.inviterName} invited you to ${input.organisationName} on Mailora`;
  return {
    subject,
    text: `${input.inviterName} invited you to join ${input.organisationName} on Mailora as ${input.roleLabel}.\n\nAccept the invitation:\n\n${input.url}\n\nThe invitation expires in ${input.validDays} days. If you weren't expecting it, you can ignore this email.\n`,
    html: layout({
      preheader: `Join ${input.organisationName} on Mailora.`,
      heading: `Join ${input.organisationName} on Mailora`,
      paragraphs: [
        `<strong>${escapeHtml(input.inviterName)}</strong> invited you to join <strong>${escapeHtml(input.organisationName)}</strong> as <strong>${escapeHtml(input.roleLabel)}</strong>.`,
      ],
      action: { label: 'Accept invitation', url: input.url },
      footnote: `This invitation expires in ${input.validDays} days. If you weren't expecting it, you can ignore this email.`,
    }),
  };
}

/**
 * Double opt-in confirmation for a sign-up form (ADR-0014). Sent from the
 * platform address on the organisation's behalf, so it names the organisation
 * plainly and says what to do if the person did not sign up.
 */
export function formConfirmationTemplate(input: {
  organisationName: string;
  url: string;
  validDays: number;
}): RenderedEmail {
  const subject = `Confirm your subscription to ${input.organisationName}`;
  return {
    subject,
    text: `Please confirm that you want to receive emails from ${input.organisationName}.\n\nConfirm your subscription:\n\n${input.url}\n\nThe link expires in ${input.validDays} days. If you did not sign up, ignore this email: you will not be subscribed.\n`,
    html: layout({
      preheader: `One click to start receiving emails from ${input.organisationName}.`,
      heading: 'Confirm your subscription',
      paragraphs: [
        `Please confirm that you want to receive emails from <strong>${escapeHtml(input.organisationName)}</strong>.`,
      ],
      action: { label: 'Confirm subscription', url: input.url },
      footnote: `The link expires in ${input.validDays} days. If you did not sign up, ignore this email: you will not be subscribed. Sent by Mailora on behalf of ${escapeHtml(input.organisationName)}.`,
    }),
  };
}

/** Billing (ADR-0016): a payment was received. Amounts are already formatted. */
export function billingReceiptTemplate(input: {
  organisationName: string;
  planName: string;
  invoiceNumber: string;
  total: string;
  url: string;
}): RenderedEmail {
  const subject = `Payment received: ${input.invoiceNumber}`;
  return {
    subject,
    text: `Thank you. We received ${input.total} for the ${input.planName} plan for ${input.organisationName}.\n\nInvoice ${input.invoiceNumber}:\n\n${input.url}\n`,
    html: layout({
      preheader: `${input.total} for the ${input.planName} plan.`,
      heading: 'Payment received',
      paragraphs: [
        `Thank you. We received <strong>${escapeHtml(input.total)}</strong> for the ${escapeHtml(input.planName)} plan for ${escapeHtml(input.organisationName)}.`,
      ],
      action: { label: `View invoice ${input.invoiceNumber}`, url: input.url },
      footnote: 'You get this email because you manage billing for this organisation in Mailora.',
    }),
  };
}

/** Billing (ADR-0016): something about the plan changed, or a limit is near. */
export function billingNoticeTemplate(input: {
  organisationName: string;
  heading: string;
  body: string;
  url: string;
  action: string;
}): RenderedEmail {
  return {
    subject: `${input.heading} · ${input.organisationName}`,
    text: `${input.body}\n\n${input.action}:\n\n${input.url}\n`,
    html: layout({
      preheader: input.body.slice(0, 120),
      heading: input.heading,
      paragraphs: [escapeHtml(input.body)],
      action: { label: input.action, url: input.url },
      footnote: 'You get this email because you manage billing for this organisation in Mailora.',
    }),
  };
}

/** Resource warnings for the platform administrators (ADR-0017). */
export function platformAlertTemplate(input: {
  alerts: { level: 'warning' | 'critical'; message: string }[];
  url: string;
}): RenderedEmail {
  const critical = input.alerts.some((a) => a.level === 'critical');
  const heading = critical ? 'Mailora needs attention now' : 'Mailora resource warning';
  const lines = input.alerts.map(
    (a) => `${a.level === 'critical' ? 'Critical' : 'Warning'}: ${a.message}`,
  );
  return {
    subject: `${heading} (${input.alerts.length})`,
    text: `${lines.join('\n')}\n\nOpen the monitor:\n\n${input.url}\n`,
    html: layout({
      preheader: lines[0]?.slice(0, 120) ?? heading,
      heading,
      paragraphs: lines.map(escapeHtml),
      action: { label: 'Open the monitor', url: input.url },
      footnote:
        'You get this email because you are a Mailora platform administrator. Each warning is sent at most once every 6 hours while it lasts.',
    }),
  };
}

/** Two-factor sign-in changed (slice 22b). Always to the account's address. */
export function mfaChangedTemplate(input: {
  name: string;
  change:
    | 'enabled'
    | 'disabled'
    | 'reset-by-admin'
    | 'recovery-used'
    | 'recovery-regenerated'
    | 'throttled';
  settingsUrl: string;
  resetUrl: string;
}): RenderedEmail {
  const what = {
    enabled: {
      subject: 'Two-factor sign-in is on for your Mailora account',
      body: 'Two-factor sign-in was just turned on. From now on, signing in needs a code from your authenticator app or one of your recovery codes. Your other sessions were signed out.',
    },
    disabled: {
      subject: 'Two-factor sign-in was turned off',
      body: 'Two-factor sign-in was just turned off for your Mailora account. Signing in now needs only your password.',
    },
    'reset-by-admin': {
      subject: 'Two-factor sign-in was turned off by Mailora support',
      body: 'Mailora support turned off two-factor sign-in for your account, as asked. Signing in now needs only your password; you can turn it on again in your account settings.',
    },
    'recovery-used': {
      subject: 'A recovery code was used to sign in to Mailora',
      body: 'One of your recovery codes was just used to sign in. Each code works once. If it was not you, whoever used it may have your other codes too: reset your password, then make new recovery codes in your account settings.',
    },
    throttled: {
      subject: 'Someone entered your Mailora password and several wrong codes',
      body: 'Your password was entered correctly, then several wrong two-factor codes, so code checks are paused for a while. If this was not you, someone knows your password: reset it now. Your account stays protected by your authenticator app meanwhile.',
    },
    'recovery-regenerated': {
      subject: 'New Mailora recovery codes were made',
      body: 'A new set of recovery codes was just made for your account. The old codes no longer work.',
    },
  }[input.change];
  return {
    subject: what.subject,
    text: `Hi ${input.name},\n\n${what.body}\n\nYour account settings: ${input.settingsUrl}\n\nIf this wasn't you, reset your password now: ${input.resetUrl}\n`,
    html: layout({
      preheader: what.body,
      heading: what.subject,
      paragraphs: [
        `Hi ${escapeHtml(input.name)},`,
        what.body,
        `<a href="${escapeHtml(input.settingsUrl)}" style="color:#a8330a">Open your account settings</a>.`,
        `If this wasn't you, <a href="${escapeHtml(input.resetUrl)}" style="color:#a8330a">reset your password now</a>.`,
      ],
      footnote: 'You are receiving this security notice because of a change to your account.',
    }),
  };
}

export function exportReadyTemplate(input: {
  name: string;
  label: string;
  url: string;
  validDays: number;
}): RenderedEmail {
  const subject = `Your ${input.label.toLowerCase()} export is ready`;
  const body = `The export you asked for (${input.label.toLowerCase()}) is ready to download in Mailora. It can be downloaded for ${input.validDays} days, and only by you, while you are signed in.`;
  return {
    subject,
    text: `Hi ${input.name},\n\n${body}\n\nYour exports: ${input.url}\n`,
    html: layout({
      preheader: body,
      heading: subject,
      paragraphs: [`Hi ${escapeHtml(input.name)},`, escapeHtml(body)],
      action: { label: 'Go to your exports', url: input.url },
      footnote:
        'The file itself is not attached: it may hold personal data, so it stays in Mailora.',
    }),
  };
}
