/** Tracking tokens, link preparation and request classification (ADR-0012). */
import { describe, expect, it } from 'vitest';
import {
  classifyRequest,
  personaliseTracking,
  prepareTracking,
  signTrackingToken,
  verifyTrackingToken,
} from '../src/delivery/tracking.js';

const SECRET = 'test-secret-that-is-long-enough-1234567890';
const target = {
  organisationId: '0b7c6c7e-3f7a-4a35-9d3b-2f0f6d6c1a11',
  campaignId: '5f1e2d3c-4b5a-4678-9abc-def012345678',
  recipientId: 123456789,
};

describe('tracking tokens', () => {
  it('round-trips and refuses tampering, other secrets and junk', () => {
    const token = signTrackingToken(SECRET, target);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(verifyTrackingToken(SECRET, token)).toEqual(target);
    expect(verifyTrackingToken('another-secret-that-is-long-enough-12345', token)).toBeNull();
    const flipped = token.slice(0, 10) + (token[10] === 'A' ? 'B' : 'A') + token.slice(11);
    expect(verifyTrackingToken(SECRET, flipped)).toBeNull();
    expect(verifyTrackingToken(SECRET, token.slice(0, -2))).toBeNull();
    expect(verifyTrackingToken(SECRET, '')).toBeNull();
    expect(verifyTrackingToken(SECRET, '!!!')).toBeNull();
    expect(verifyTrackingToken(SECRET, 'A'.repeat(5000))).toBeNull();
  });
});

describe('prepareTracking', () => {
  const html =
    '<html><body><a href="https://example.com/a?x=1&amp;y=2">A</a> <a class="b" href="https://example.com/a?x=1&amp;y=2">again</a>' +
    '<a href="mailto:hi@example.com">mail</a><a href="#top">top</a>' +
    '<a href="{{unsubscribe_url}}">Unsubscribe</a><a href="https://example.com/{{contact.id}}">mine</a>' +
    '<a href="http://example.org/b">B</a></body></html>';

  it('numbers each distinct web link once and leaves the rest alone', () => {
    const out = prepareTracking(html, { trackOpens: true, trackClicks: true });
    expect(out.links).toEqual(['https://example.com/a?x=1&y=2', 'http://example.org/b']);
    expect(out.html.match(/\{\{mlrt-0\}\}/g)).toHaveLength(2);
    expect(out.html).toContain('href="{{mlrt-1}}"');
    expect(out.html).toContain('href="mailto:hi@example.com"');
    expect(out.html).toContain('href="#top"');
    expect(out.html).toContain('href="{{unsubscribe_url}}"');
    expect(out.html).toContain('href="https://example.com/{{contact.id}}"');
    expect(out.html).toMatch(/\{\{mlrt-open\}\}<\/body>/);
  });

  it('does nothing when tracking is off', () => {
    expect(prepareTracking(html, { trackOpens: false, trackClicks: false })).toEqual({
      html,
      links: [],
      added: [],
    });
    const opensOnly = prepareTracking(html, { trackOpens: true, trackClicks: false });
    expect(opensOnly.links).toEqual([]);
    expect(opensOnly.html).toContain('href="http://example.org/b"');
  });

  it('tracks only links that parse, stored percent-encoded', () => {
    const out = prepareTracking(
      '<a href="http://">empty</a><a href="https://">empty</a><a href="https://example.com/café">accent</a><a href="https://例え.jp/">idn</a>',
      { trackOpens: false, trackClicks: true },
    );
    expect(out.links).toEqual(['https://example.com/caf%C3%A9', 'https://xn--r8jz45g.jp/']);
    expect(out.html).toContain('href="http://"');
    expect(out.html).toContain('href="https://"');
  });

  it('stops numbering at the link limit', () => {
    const many = Array.from(
      { length: 510 },
      (_, i) => `<a href="https://example.com/${i}">x</a>`,
    ).join('');
    const out = prepareTracking(many, { trackOpens: false, trackClicks: true });
    expect(out.links).toHaveLength(500);
    expect(out.html).toContain('href="https://example.com/509"');
  });

  it('fills a recipient’s links and image', () => {
    const { html: prepared } = prepareTracking(html, { trackOpens: true, trackClicks: true });
    const token = signTrackingToken(SECRET, target);
    const out = personaliseTracking(prepared, 'https://app.example', token);
    expect(out).toContain(`href="https://app.example/api/t/c/${token}/0"`);
    expect(out).toContain(`<img src="https://app.example/api/t/o/${token}.gif"`);
    expect(out).not.toContain('{{mlrt');
  });
});

describe('classifyRequest', () => {
  it.each([
    ['Mozilla/5.0', 'GET', { agent: 'privacy_proxy', client: 'apple_mail', device: 'unknown' }],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      'GET',
      { agent: 'person', client: 'apple_mail', device: 'mobile' },
    ],
    [
      'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)',
      'GET',
      { agent: 'person', client: 'gmail', device: 'unknown' },
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'GET',
      { agent: 'person', client: 'browser', device: 'desktop' },
    ],
    [
      'Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0.17)',
      'GET',
      { agent: 'person', client: 'outlook', device: 'desktop' },
    ],
    ['', 'GET', { agent: 'scanner' }],
    ['python-requests/2.32', 'GET', { agent: 'scanner' }],
    ['Mozilla/5.0 (compatible; Barracuda Sentinel)', 'GET', { agent: 'scanner' }],
    ['Mozilla/5.0 (Macintosh) Chrome/131.0 Safari/537.36', 'HEAD', { agent: 'scanner' }],
  ])('%s %s', (ua, method, expected) => {
    expect(classifyRequest(ua, method)).toMatchObject(expected);
  });
});
