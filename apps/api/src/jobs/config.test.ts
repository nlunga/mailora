import { describe, expect, it } from 'vitest';
import {
  deliveryProviderConfig,
  liveEmailRelayConfig,
  loadWorkerConfig,
  mailTransportConfig,
} from './config.js';
import { loadConfig } from '../config.js';
import { bounceMailboxUrl, headerValues, readText } from './bounce-mailbox.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  APP_ORIGIN: 'https://app.example.com',
};
/** Production settings that are not under test. */
const delivery = {
  MAIL_FROM: 'Mailora <no-reply@mail.example.com>',
  UNSUBSCRIBE_SECRET: 'test-only-secret-'.padEnd(40, 'x'),
  DELIVERY_SMTP_HOST: 'smtp.delivery.example.com',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
  BILLING_PROVIDER: 'paystack',
  PAYSTACK_SECRET_KEY: 'sk_live_0123456789abcdef0123',
};

describe('worker configuration', () => {
  it('defaults to a local SMTP catcher outside production', () => {
    const config = loadWorkerConfig({ ...base, NODE_ENV: 'development' });
    expect(mailTransportConfig(config)).toMatchObject({
      kind: 'smtp',
      host: '127.0.0.1',
      port: 1025,
      requireTLS: false,
    });
  });

  it('requires TLS for SMTP in production unless using implicit TLS', () => {
    const starttls = loadWorkerConfig({
      ...base,
      ...delivery,
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.example.com',
    });
    expect(mailTransportConfig(starttls)).toMatchObject({ requireTLS: true, secure: false });
    const implicit = loadWorkerConfig({
      ...base,
      ...delivery,
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
    });
    expect(mailTransportConfig(implicit)).toMatchObject({ requireTLS: false, secure: true });
  });

  it('configures campaign delivery: a local catcher by default, TLS and a secret in production', () => {
    const dev = loadWorkerConfig({ ...base, NODE_ENV: 'development' });
    expect(deliveryProviderConfig(dev)).toMatchObject({
      kind: 'smtp',
      host: '127.0.0.1',
      port: 1025,
      requireTLS: false,
    });
    const prod = loadWorkerConfig({ ...base, ...delivery, NODE_ENV: 'production', SMTP_HOST: 'h' });
    expect(deliveryProviderConfig(prod)).toMatchObject({
      kind: 'smtp',
      host: 'smtp.delivery.example.com',
      requireTLS: true,
    });
    expect(() => loadWorkerConfig({ ...base, NODE_ENV: 'production', SMTP_HOST: 'h' })).toThrow(
      /UNSUBSCRIBE_SECRET must be set[\s\S]*DELIVERY_SMTP_HOST must be set/,
    );
    expect(() => loadWorkerConfig({ ...base, UNSUBSCRIBE_SECRET: 'too-short' })).toThrow(
      /UNSUBSCRIBE_SECRET/,
    );
    // Empty (as copied from .env.example) means unset: the development default.
    expect(() => loadWorkerConfig({ ...base, UNSUBSCRIBE_SECRET: '' })).not.toThrow();
    expect(() =>
      loadWorkerConfig({
        ...base,
        NODE_ENV: 'production',
        SMTP_HOST: 'h',
        UNSUBSCRIBE_SECRET: '',
        DATA_ENCRYPTION_KEY: delivery.DATA_ENCRYPTION_KEY,
        DELIVERY_SMTP_HOST: 'd',
      }),
    ).toThrow(/UNSUBSCRIBE_SECRET must be set/);
    const ses = loadWorkerConfig({
      ...base,
      DELIVERY_PROVIDER: 'ses',
      SES_REGION: 'eu-west-1',
      SES_CONFIGURATION_SET: 'mailora-events',
    });
    expect(deliveryProviderConfig(ses)).toEqual({
      kind: 'ses',
      region: 'eu-west-1',
      configurationSet: 'mailora-events',
    });
    expect(() => loadWorkerConfig({ ...base, DELIVERY_PROVIDER: 'ses' })).toThrow(/SES_REGION/);
    expect(() =>
      loadWorkerConfig({ ...base, DELIVERY_PROVIDER: 'ses', SES_REGION: 'not a region' }),
    ).toThrow(/SES_REGION/);
  });

  it('refuses unsafe production settings, naming each problem', () => {
    expect(() =>
      loadWorkerConfig({ ...base, NODE_ENV: 'production', APP_ORIGIN: 'http://app.example.com' }),
    ).toThrow(/SMTP_HOST must be set[\s\S]*APP_ORIGIN must use https/);
    expect(() =>
      loadWorkerConfig({ ...base, NODE_ENV: 'production', MAIL_TRANSPORT: 'log' }),
    ).toThrow(/MAIL_TRANSPORT=log is not allowed/);
  });

  it('takes a bounce mailbox for the SMTP relay only, both settings together (ADR-0031)', () => {
    const bounce = {
      DELIVERY_BOUNCE_ADDRESS: 'bounces@bounce.example.com',
      DELIVERY_BOUNCE_IMAP_URL: 'imaps://bounces%40bounce.example.com:pw@imap.example.com/INBOX',
    };
    expect(loadWorkerConfig({ ...base, ...bounce }).DELIVERY_BOUNCE_ADDRESS).toBe(
      'bounces@bounce.example.com',
    );
    expect(
      loadWorkerConfig({ ...base, DELIVERY_BOUNCE_ADDRESS: '', DELIVERY_BOUNCE_IMAP_URL: '' }),
    ).toMatchObject({ DELIVERY_BOUNCE_ADDRESS: undefined, DELIVERY_BOUNCE_IMAP_URL: undefined });
    expect(() =>
      loadWorkerConfig({ ...base, DELIVERY_BOUNCE_ADDRESS: bounce.DELIVERY_BOUNCE_ADDRESS }),
    ).toThrow(/Set both/);
    expect(() =>
      loadWorkerConfig({ ...base, DELIVERY_BOUNCE_IMAP_URL: bounce.DELIVERY_BOUNCE_IMAP_URL }),
    ).toThrow(/Set both/);
    expect(() =>
      loadWorkerConfig({ ...base, ...bounce, DELIVERY_PROVIDER: 'ses', SES_REGION: 'eu-west-1' }),
    ).toThrow(/for DELIVERY_PROVIDER=smtp/);
    expect(() =>
      loadWorkerConfig({ ...base, ...bounce, DELIVERY_BOUNCE_ADDRESS: 'b+x@bounce.example.com' }),
    ).toThrow(/without a \+ part/);
    for (const url of [
      'https://imap.example.com',
      'imaps://imap.example.com',
      'imaps://u@imap.example.com',
    ]) {
      expect(
        () => loadWorkerConfig({ ...base, ...bounce, DELIVERY_BOUNCE_IMAP_URL: url }),
        url,
      ).toThrow(/DELIVERY_BOUNCE_IMAP_URL/);
    }
    // Plain IMAP for a local test server only.
    const plain = { ...bounce, DELIVERY_BOUNCE_IMAP_URL: 'imap://u:p@127.0.0.1:1143' };
    expect(loadWorkerConfig({ ...base, ...plain }).DELIVERY_BOUNCE_IMAP_URL).toBe(
      plain.DELIVERY_BOUNCE_IMAP_URL,
    );
    expect(() =>
      loadWorkerConfig({ ...base, ...delivery, ...plain, NODE_ENV: 'production', SMTP_HOST: 'h' }),
    ).toThrow(/DELIVERY_BOUNCE_IMAP_URL must use imaps/);
    expect(() =>
      loadWorkerConfig({ ...base, ...delivery, ...bounce, NODE_ENV: 'production', SMTP_HOST: 'h' }),
    ).not.toThrow();
  });

  it('never echoes the mailbox password, however the address is written (AUD-529)', () => {
    const bounce = { DELIVERY_BOUNCE_ADDRESS: 'bounces@bounce.example.com' };
    for (const url of [
      'imaps://u:pa#ss-hunter2@imap.example.com',
      'not a url with pw:hunter2',
      'imaps://u:50%off-hunter2@imap.example.com',
      'imaps://u:hunter2@/INBOX',
    ]) {
      let message = '';
      try {
        loadWorkerConfig({ ...base, ...bounce, DELIVERY_BOUNCE_IMAP_URL: url });
      } catch (err) {
        message = `${String(err)} ${JSON.stringify(err)}`;
      }
      expect(message, url).toMatch(/DELIVERY_BOUNCE_IMAP_URL/);
      expect(message, url).not.toContain('hunter2');
    }
  });

  it('refuses plain IMAP in production however the scheme is written (AUD-537)', () => {
    const settings = {
      ...base,
      ...delivery,
      NODE_ENV: 'production',
      SMTP_HOST: 'h',
      DELIVERY_BOUNCE_ADDRESS: 'bounces@bounce.example.com',
    };
    for (const url of ['imap://u:p@imap.example.com', 'IMAP://u:p@imap.example.com']) {
      expect(() => loadWorkerConfig({ ...settings, DELIVERY_BOUNCE_IMAP_URL: url }), url).toThrow(
        /must use imaps/,
      );
    }
    expect(
      loadWorkerConfig({ ...settings, DELIVERY_BOUNCE_IMAP_URL: 'IMAPS://u:p@imap.example.com' })
        .DELIVERY_BOUNCE_IMAP_URL,
    ).toBeDefined();
  });

  it('leaves room for the token in the bounce address (AUD-539)', () => {
    const imap = { DELIVERY_BOUNCE_IMAP_URL: 'imaps://u:p@imap.example.com' };
    expect(() =>
      loadWorkerConfig({
        ...base,
        ...imap,
        DELIVERY_BOUNCE_ADDRESS: `${'b'.repeat(28)}@x.example`,
      }),
    ).toThrow(/at most 27/);
    expect(
      loadWorkerConfig({ ...base, ...imap, DELIVERY_BOUNCE_ADDRESS: `${'b'.repeat(27)}@x.example` })
        .DELIVERY_BOUNCE_ADDRESS,
    ).toBeDefined();
  });

  it('never echoes secret values in errors', () => {
    try {
      loadWorkerConfig({ ...base, NODE_ENV: 'production', SMTP_PASSWORD: 'hunter2-secret' });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain('hunter2-secret');
    }
  });

  it('sends platform email through the SES API when asked (ADR-0036)', () => {
    const ses = loadWorkerConfig({ ...base, MAIL_TRANSPORT: 'ses', SES_REGION: 'eu-west-1' });
    expect(mailTransportConfig(ses)).toEqual({
      kind: 'ses',
      from: ses.MAIL_FROM,
      region: 'eu-west-1',
      configurationSet: undefined,
    });
    expect(
      mailTransportConfig(
        loadWorkerConfig({
          ...base,
          MAIL_TRANSPORT: 'ses',
          SES_REGION: 'eu-west-1',
          MAIL_SES_CONFIGURATION_SET: 'platform-mail',
        }),
      ),
    ).toMatchObject({ configurationSet: 'platform-mail' });
    expect(() => loadWorkerConfig({ ...base, MAIL_TRANSPORT: 'ses' })).toThrow(
      /SES_REGION must be set for MAIL_TRANSPORT=ses/,
    );
    expect(() =>
      loadWorkerConfig({ ...base, MAIL_SES_CONFIGURATION_SET: 'platform-mail' }),
    ).toThrow(/MAIL_SES_CONFIGURATION_SET is for MAIL_TRANSPORT=ses/);
    expect(() =>
      loadWorkerConfig({
        ...base,
        MAIL_TRANSPORT: 'ses',
        SES_REGION: 'eu-west-1',
        MAIL_SES_CONFIGURATION_SET: 'bad name!',
      }),
    ).toThrow(/MAIL_SES_CONFIGURATION_SET/);
    // Production: no SMTP server needed with SES, and the shipped empty lines are fine.
    const prod = { ...base, ...delivery, NODE_ENV: 'production', DELIVERY_SMTP_HOST: 'relay' };
    expect(() => loadWorkerConfig(prod)).toThrow(/SMTP_HOST must be set/);
    const sesProd = {
      ...prod,
      MAIL_TRANSPORT: 'ses',
      SES_REGION: 'eu-west-1',
      MAIL_FROM: 'Mailora <no-reply@mail.example.com>',
    };
    expect(
      loadWorkerConfig({
        ...sesProd,
        SMTP_HOST: '',
        SMTP_USER: '',
        SMTP_PASSWORD: '',
        MAIL_SES_CONFIGURATION_SET: '',
        SES_CONFIGURATION_SET: '',
      }),
    ).toMatchObject({
      MAIL_TRANSPORT: 'ses',
      SMTP_HOST: undefined,
      MAIL_SES_CONFIGURATION_SET: undefined,
    });
    // The development sender is refused with SES, where it can never work.
    expect(() =>
      loadWorkerConfig({ ...sesProd, MAIL_FROM: 'Mailora <no-reply@localhost>' }),
    ).toThrow(/MAIL_FROM must be an address at your own domain/);
    // Never the campaigns' configuration set, whose events Mailora reads.
    expect(() =>
      loadWorkerConfig({
        ...sesProd,
        SES_CONFIGURATION_SET: 'campaigns',
        MAIL_SES_CONFIGURATION_SET: 'campaigns',
      }),
    ).toThrow(/must not be the campaigns'/);
    expect(() => loadWorkerConfig({ ...base, SES_CONFIGURATION_SET: 'bad name!' })).toThrow(
      /SES_CONFIGURATION_SET/,
    );
  });

  it('shares the sending domain settings with the API, refusing the unsafe ones in production', () => {
    const dev = loadWorkerConfig({ ...base, NODE_ENV: 'development' });
    expect(dev.SENDING_DOMAIN_POLICY).toBe('require');
    expect(dev.SENDING_SPF_INCLUDE).toBeUndefined();
    expect(
      loadWorkerConfig({ ...base, SENDING_SPF_INCLUDE: 'AmazonSES.com' }).SENDING_SPF_INCLUDE,
    ).toBe('amazonses.com');
    const prod = { ...base, ...delivery, NODE_ENV: 'production', SMTP_HOST: 'h' };
    expect(() => loadWorkerConfig(prod)).not.toThrow();
    expect(() => loadWorkerConfig({ ...prod, DATA_ENCRYPTION_KEY: '' })).toThrow(
      /DATA_ENCRYPTION_KEY must be set/,
    );
    expect(() => loadWorkerConfig({ ...prod, SENDING_DOMAIN_POLICY: 'warn' })).toThrow(
      /SENDING_DOMAIN_POLICY=warn/,
    );
    expect(() => loadWorkerConfig({ ...base, DATA_ENCRYPTION_KEY: 'short' })).toThrow(
      /DATA_ENCRYPTION_KEY/,
    );
    // Data key rotation (ADR-0034): the same previous keys as the API.
    const old = Buffer.alloc(32, 4).toString('base64');
    expect(
      loadWorkerConfig({ ...prod, DATA_ENCRYPTION_KEY_PREVIOUS: old }).DATA_ENCRYPTION_KEY_PREVIOUS,
    ).toEqual([old]);
    expect(() =>
      loadWorkerConfig({ ...prod, DATA_ENCRYPTION_KEY_PREVIOUS: prod.DATA_ENCRYPTION_KEY }),
    ).toThrow(/must not repeat/);
  });
});

describe('bounce mailbox address (ADR-0031)', () => {
  it('reads the server, sign-in and mailbox, decoding escapes', () => {
    expect(bounceMailboxUrl('imaps://b%40x.example:p%3Aw@imap.example.com/Bounces%20In')).toEqual({
      host: 'imap.example.com',
      port: 993,
      secure: true,
      user: 'b@x.example',
      password: 'p:w',
      mailbox: 'Bounces In',
    });
    expect(bounceMailboxUrl('imap://u:p@127.0.0.1:1143')).toMatchObject({
      port: 1143,
      secure: false,
      mailbox: 'INBOX',
    });
    expect(bounceMailboxUrl('imap://u:p@localhost').port).toBe(143);
  });
});

describe('bounce mailbox reading (ADR-0031)', () => {
  it('takes header values from a raw block, unfolding them', () => {
    const raw = Buffer.from(
      'To: Bounces\r\n <bounces+1.abc@x.example>\r\nnot a header bounces+3.x@x.example\r\nDelivered-To: bounces+2.def@x.example\r\n\r\n',
    );
    expect(headerValues(raw)).toEqual([
      'Bounces <bounces+1.abc@x.example>',
      'bounces+2.def@x.example',
    ]);
    expect(headerValues(undefined)).toEqual([]);
  });

  it('reads a stream up to a limit', async () => {
    async function* chunks() {
      yield Buffer.from('abc');
      yield 'def';
      yield Buffer.from('ghi');
    }
    expect(await readText(chunks(), 100)).toBe('abcdefghi');
    expect(await readText(chunks(), 5)).toBe('abcde');
    // Stops reading at the limit: a stream that never ends is no trouble.
    async function* endless() {
      for (;;) yield Buffer.alloc(1024, 'a');
    }
    expect((await readText(endless(), 4096)).length).toBe(4096);
  });
});

describe('real email from a staging server (ADR-0038)', () => {
  const staging = {
    ...base,
    ...delivery,
    NODE_ENV: 'production',
    SMTP_HOST: 'mailpit',
    PAYSTACK_SECRET_KEY: 'sk_test_0123456789abcdef0123',
    PAYSTACK_ALLOW_TEST_KEY: 'true',
    STAGING_LIVE_EMAIL: 'true',
    STAGING_LIVE_SMTP_HOST: 'smtp.relay.example',
    STAGING_LIVE_MAIL_FROM: 'Mailora <no-reply@staging.example.com>',
  };

  it('has no relay unless the server is marked as staging and names one', () => {
    expect(
      liveEmailRelayConfig(loadWorkerConfig({ ...staging, STAGING_LIVE_EMAIL: 'false' })),
    ).toBeNull();
    expect(
      liveEmailRelayConfig(loadWorkerConfig({ ...staging, STAGING_LIVE_SMTP_HOST: '' })),
    ).toBeNull();
    expect(liveEmailRelayConfig(loadWorkerConfig(staging))).toMatchObject({
      from: 'Mailora <no-reply@staging.example.com>',
      smtp: { host: 'smtp.relay.example', port: 587, requireTLS: true },
    });
  });

  it.each([
    [
      'a live Paystack key',
      { PAYSTACK_SECRET_KEY: 'sk_live_0123456789abcdef0123' },
      /live Paystack/,
    ],
    ['no sender', { STAGING_LIVE_MAIL_FROM: '' }, /STAGING_LIVE_MAIL_FROM/],
    ['a localhost sender', { STAGING_LIVE_MAIL_FROM: 'M <a@localhost>' }, /STAGING_LIVE_MAIL_FROM/],
    ['SES delivery', { DELIVERY_PROVIDER: 'ses', SES_REGION: 'eu-west-1' }, /DELIVERY_PROVIDER/],
  ])('refuses to start with %s, in the API and the worker', (_name, over, message) => {
    expect(() => loadWorkerConfig({ ...staging, ...over })).toThrow(message);
    expect(() => loadConfig({ ...staging, ...over })).toThrow(message);
  });

  it.each(['SMTP_HOST', 'DELIVERY_SMTP_HOST'])(
    'refuses the live relay as the usual server (%s)',
    (name) => {
      expect(() => loadWorkerConfig({ ...staging, [name]: 'SMTP.relay.example' })).toThrow(
        new RegExp(`\\b${name} must be the mail catcher`),
      );
    },
  );
});
