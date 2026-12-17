import { describe, expect, it } from 'vitest';
import {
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

  it('escapes all HTML-significant characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
});
