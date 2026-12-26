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
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#363e4e">${html}</p>`;
  const button = input.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="border-radius:8px;background:#3b3fd8">
<a href="${escapeHtml(input.action.url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${escapeHtml(input.action.label)}</a>
</td></tr></table>
${p(`Or paste this link into your browser:<br><a href="${escapeHtml(input.action.url)}" style="color:#3033b4;word-break:break-all">${escapeHtml(input.action.url)}</a>`)}`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.heading)}</title></head>
<body style="margin:0;padding:0;background:#f7f8fa;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #dfe3ea;border-radius:12px">
<tr><td style="padding:32px">
<p style="margin:0 0 24px;font-size:17px;font-weight:700;color:#141922">Mailora</p>
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#141922">${escapeHtml(input.heading)}</h1>
${input.paragraphs.map(p).join('\n')}
${button}
<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#6b7588">${input.footnote}</p>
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

export function passwordChangedTemplate(input: { name: string; resetUrl: string }): RenderedEmail {
  const subject = 'Your Mailora password was changed';
  return {
    subject,
    text: `Hi ${input.name},\n\nThe password for your Mailora account was just changed, and all your sessions were signed out.\n\nIf this wasn't you, reset your password now: ${input.resetUrl}\n`,
    html: layout({
      preheader: 'Your password was changed and all sessions were signed out.',
      heading: subject,
      paragraphs: [
        `Hi ${escapeHtml(input.name)},`,
        'The password for your Mailora account was just changed, and all your sessions were signed out.',
        `If this wasn't you, <a href="${escapeHtml(input.resetUrl)}" style="color:#3033b4">reset your password now</a>.`,
      ],
      footnote: 'You are receiving this security notice because of a change to your account.',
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
