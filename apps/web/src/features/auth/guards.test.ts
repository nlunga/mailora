import { describe, expect, it } from 'vitest';
import { safeNextPath } from './guards';

describe('safeNextPath', () => {
  it('allows same-site relative paths', () => {
    expect(safeNextPath('/app/settings/team?tab=1')).toBe('/app/settings/team?tab=1');
  });

  it.each([
    null,
    '',
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '/\t/evil.example',
    '/\\/evil.example',
    '/%5Cevil.example',
    'javascript:alert(1)',
  ])('never leaves the origin for %j', (value) => {
    const next = safeNextPath(value);
    expect(new URL(next, window.location.origin).origin).toBe(window.location.origin);
  });

  it('falls back to /app for absolute and protocol-relative URLs', () => {
    expect(safeNextPath('https://evil.example')).toBe('/app');
    expect(safeNextPath('//evil.example')).toBe('/app');
  });

  it('keeps search and hash', () => {
    expect(safeNextPath('/app/settings/team?x=1#members')).toBe('/app/settings/team?x=1#members');
  });
});
