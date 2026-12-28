/** Platform email through the SES API (ADR-0036). */
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { createMailer } from './mailer.js';

function fakeSes(fail?: string) {
  const inputs: Array<Record<string, unknown>> = [];
  return {
    inputs,
    client: {
      send: async (command: { input: Record<string, unknown> }) => {
        if (fail) throw Object.assign(new Error('refused'), { name: fail });
        inputs.push(command.input);
        return { MessageId: '0102018c-ses-id' };
      },
    },
  };
}

const email = {
  to: 'ada@example.com',
  subject: 'Verify your email',
  text: 'Open https://app.example.com/verify?token=abc',
  html: '<p>Open the link</p>',
};
const logger = pino({ level: 'silent' });

describe('platform email through SES (ADR-0036)', () => {
  it('sends the whole message through SES, from the platform address, marked automatic', async () => {
    const ses = fakeSes();
    const mailer = createMailer(
      { kind: 'ses', from: 'Mailora <no-reply@mailora.example>', region: 'eu-west-1' },
      logger,
      { sesClient: ses.client as never },
    );
    expect(await mailer.send(email)).toEqual({ messageId: '0102018c-ses-id' });
    expect(ses.inputs).toHaveLength(1);
    const input = ses.inputs[0]!;
    // No configuration set unless one is named: campaign events stay apart.
    expect(input).not.toHaveProperty('ConfigurationSetName');
    const raw = Buffer.from((input.Content as { Raw: { Data: Uint8Array } }).Raw.Data).toString(
      'utf8',
    );
    expect(raw).toMatch(/^From: Mailora <no-reply@mailora\.example>$/m);
    expect(raw).toMatch(/^To: ada@example\.com$/m);
    expect(raw).toMatch(/^Subject: Verify your email$/m);
    expect(raw).toMatch(/^Auto-Submitted: auto-generated$/m);
    expect(raw).toContain('token=abc');
    expect(input).toMatchObject({
      FromEmailAddress: 'Mailora <no-reply@mailora.example>',
      Destination: { ToAddresses: ['ada@example.com'] },
    });
    mailer.close();
  });

  it('uses the platform email configuration set when one is named', async () => {
    const ses = fakeSes();
    const mailer = createMailer(
      {
        kind: 'ses',
        from: 'no-reply@mailora.example',
        region: 'eu-west-1',
        configurationSet: 'platform',
      },
      logger,
      { sesClient: ses.client as never },
    );
    await mailer.send(email);
    expect(ses.inputs[0]).toMatchObject({ ConfigurationSetName: 'platform' });
  });

  it('fails the send when SES refuses, so the job tries again', async () => {
    const mailer = createMailer(
      { kind: 'ses', from: 'no-reply@mailora.example', region: 'eu-west-1' },
      logger,
      { sesClient: fakeSes('MessageRejected').client as never },
    );
    await expect(mailer.send(email)).rejects.toMatchObject({ name: 'MessageRejected' });
  });

  it('tries loading SES again after a failed load, rather than failing for good', async () => {
    let attempts = 0;
    const flaky = {
      send: async (command: { input: Record<string, unknown> }) => {
        attempts += 1;
        return { MessageId: `id-${attempts}`, input: command.input };
      },
    };
    // The client is built inside the load: a throwing getter stands in for a failed load.
    let fail = true;
    const options = {
      get sesClient() {
        if (fail) throw new Error('module not found');
        return flaky as never;
      },
    };
    const mailer = createMailer(
      { kind: 'ses', from: 'no-reply@mailora.example', region: 'eu-west-1' },
      logger,
      options,
    );
    await expect(mailer.send(email)).rejects.toThrow('module not found');
    fail = false;
    expect(await mailer.send(email)).toEqual({ messageId: 'id-1' });
  });

  it('records which SES error it was, without its message', async () => {
    const { EmailDeliveryError } = await import('../jobs/platform-email.js');
    const sesError = Object.assign(new Error('Email address is not verified: ada@example.com'), {
      name: 'MessageRejected',
      code: 'ESES',
    });
    const recorded = new EmailDeliveryError(sesError);
    expect(recorded.code).toBe('ESES MessageRejected');
    expect(recorded.message).toBe('Email delivery failed (ESES MessageRejected)');
    expect(recorded.message).not.toContain('ada@example.com');
    // A name that is not a plain word is left out.
    const odd = new EmailDeliveryError(
      Object.assign(new Error('x'), { name: 'a b@c', code: 'ESES' }),
    );
    expect(odd.code).toBe('ESES');
  });
});
