/** Social icons in emails are Mailora's own files (AUD-092). */
import { existsSync } from 'node:fs';
import { SOCIAL_NETWORKS } from '@mailora/shared';
import { expect, it } from 'vitest';
import { socialIconBaseUrl } from '../src/config.js';

const config = { APP_ORIGIN: 'https://mail.example.com/', EMAIL_SOCIAL_ICON_BASE_URL: '' };

it('defaults to the site itself, and a configured base wins', () => {
  expect(socialIconBaseUrl(config)).toBe('https://mail.example.com/email-icons/v1/');
  const own = 'https://cdn.example.com/icons/';
  expect(socialIconBaseUrl({ ...config, EMAIL_SOCIAL_ICON_BASE_URL: own })).toBe(own);
});

it('has a file for every network the builder offers', () => {
  for (const network of SOCIAL_NETWORKS) {
    const file = new URL(`../../web/public/email-icons/v1/${network}.png`, import.meta.url);
    expect(existsSync(file), network).toBe(true);
  }
});
