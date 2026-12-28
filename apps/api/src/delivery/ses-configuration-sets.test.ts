/** The SES configuration sets checked at worker start (AUD-600). */
import { describe, expect, it } from 'vitest';
import {
  checkSesConfigurationSets,
  type SesConfigurationSetApi,
} from './ses-configuration-sets.js';

function fakeSes(answers: Record<string, string | null>) {
  const asked: string[] = [];
  const api: SesConfigurationSetApi = {
    getConfigurationSet: async (name) => {
      asked.push(name);
      const error = answers[name];
      if (error) throw Object.assign(new Error('x'), { name: error });
    },
  };
  return { api, asked };
}

function log() {
  const warnings: Array<{ details: object; message: string }> = [];
  return {
    warnings,
    warn: (details: object, message: string) => warnings.push({ details, message }),
  };
}

describe('SES configuration sets at start (AUD-600)', () => {
  it('passes when every named set exists, asking once per name', async () => {
    const ses = fakeSes({ campaigns: null, platform: null });
    const l = log();
    await checkSesConfigurationSets(
      ses.api,
      ['campaigns', undefined, 'platform', 'platform'],
      'eu-west-1',
      l,
    );
    expect(ses.asked).toEqual(['campaigns', 'platform']);
    expect(l.warnings).toEqual([]);
  });

  it('refuses to start when SES says a set does not exist, naming it', async () => {
    const ses = fakeSes({ campaigns: null, platfrom: 'NotFoundException' });
    await expect(
      checkSesConfigurationSets(ses.api, ['campaigns', 'platfrom'], 'eu-west-1', log()),
    ).rejects.toThrow('SES configuration set not found in eu-west-1: platfrom');
  });

  it('only warns when the check itself fails, so sending is not taken down', async () => {
    const ses = fakeSes({ campaigns: 'AccessDeniedException' });
    const l = log();
    await checkSesConfigurationSets(ses.api, ['campaigns'], 'eu-west-1', l);
    expect(l.warnings).toEqual([
      {
        details: { configurationSet: 'campaigns', error: 'AccessDeniedException' },
        message: 'could not check SES configuration set',
      },
    ]);
  });

  it('releases the client after the check, whatever the answer', async () => {
    let closed = 0;
    const ses = fakeSes({ gone: 'NotFoundException' });
    const api = { ...ses.api, close: () => (closed += 1) };
    await expect(checkSesConfigurationSets(api, ['gone'], 'eu-west-1', log())).rejects.toThrow(
      'gone',
    );
    expect(closed).toBe(1);
  });

  it('asks nothing when no set is named', async () => {
    const ses = fakeSes({});
    await checkSesConfigurationSets(ses.api, [undefined, undefined], 'eu-west-1', log());
    expect(ses.asked).toEqual([]);
  });
});
