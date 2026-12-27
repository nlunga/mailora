import { describe, expect, it } from 'vitest';
import {
  emailChangeRequestedTemplate,
  emailChangeTakenTemplate,
  emailChangeTemplate,
  emailChangedTemplate,
  escapeHtml,
  invitationTemplate,
  passwordResetTemplate,
  verifyEmailTemplate,
} from './templates.js';

describe('platform email templates', () => {
  it('escapes user-controlled values in HTML', () => {
    const email = invitationTemplate({
      inviterName: '<script>alert(1)</script>',
      organisationName: 'Acme & "Sons"',
      roleLabel: 'Designer',
      url: 'https://app.example/invite?token=abc&x=<y>',
      validDays: 7,
    });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
    expect(email.html).toContain('Acme &amp; &quot;Sons&quot;');
    expect(email.html).toContain('token=abc&amp;x=&lt;y&gt;');
  });

  it('includes the action link in both HTML and text parts', () => {
    const url = 'https://app.example/verify-email?token=t0k';
    const email = verifyEmailTemplate({ name: 'Ada', url, validHours: 48 });
    expect(email.text).toContain(url);
    expect(email.html).toContain(`href="${url}"`);
  });

  it('states the reset link expiry', () => {
    const email = passwordResetTemplate({ name: 'Ada', url: 'https://x/r', validMinutes: 60 });
    expect(email.text).toContain('60 minutes');
  });

  it('escapes names and addresses in the email change messages', () => {
    const change = emailChangeTemplate({
      name: '<b>Ada</b>',
      newEmail: 'a&b@example.com',
      url: 'https://x/confirm-email?token=t',
      validHours: 24,
    });
    expect(change.html).toContain('&lt;b&gt;Ada&lt;/b&gt;');
    expect(change.html).toContain('a&amp;b@example.com');
    expect(change.text).toContain('24 hours');
    const changed = emailChangedTemplate({ name: 'Ada', newEmail: '<x>@example.com' });
    expect(changed.html).not.toContain('<x>');
    const requested = emailChangeRequestedTemplate({
      name: 'Ada',
      newEmail: 'x"y@example.com',
      resetUrl: 'https://x/forgot-password',
    });
    expect(requested.html).toContain('x&quot;y@example.com');
    expect(requested.html).toContain('href="https://x/forgot-password"');
    // The notice to a taken address names no one.
    expect(emailChangeTakenTemplate({ signInUrl: 'https://x/login' }).text).toContain(
      'https://x/login',
    );
  });

  it('escapes all HTML-significant characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
});
