/**
 * The SES configuration sets the worker is told to use (campaigns'
 * `SES_CONFIGURATION_SET`, platform email's `MAIL_SES_CONFIGURATION_SET`),
 * checked at start (AUD-600): a misspelt name would otherwise fail every send.
 *
 * Only SES's own answer that a set does not exist stops the worker. Any other
 * failure (no `ses:GetConfigurationSet` permission, a network error) is logged
 * and the worker starts: an optional check must not take sending down.
 */

/** The SES call used (a narrow interface, so tests can stand in for SES). */
export interface SesConfigurationSetApi {
  getConfigurationSet(name: string): Promise<void>;
  /** Releases the client once the check is done. */
  close?(): void;
}

export interface ConfigurationSetLog {
  warn(details: object, message: string): void;
}

export class MissingConfigurationSetError extends Error {
  constructor(names: string[], region: string) {
    super(
      `SES configuration set${names.length > 1 ? 's' : ''} not found in ${region}: ${names.join(', ')}`,
    );
    this.name = 'MissingConfigurationSetError';
  }
}

export async function checkSesConfigurationSets(
  api: SesConfigurationSetApi,
  names: readonly (string | undefined)[],
  region: string,
  log: ConfigurationSetLog,
): Promise<void> {
  const missing: string[] = [];
  try {
    for (const name of new Set(names.filter((n): n is string => !!n))) {
      try {
        await api.getConfigurationSet(name);
      } catch (err) {
        const errorName = String((err as { name?: unknown }).name ?? 'Error').slice(0, 64);
        if (errorName === 'NotFoundException') missing.push(name);
        else
          log.warn(
            { configurationSet: name, error: errorName },
            'could not check SES configuration set',
          );
      }
    }
  } finally {
    api.close?.();
  }
  if (missing.length > 0) throw new MissingConfigurationSetError(missing, region);
}

/** The real SES v2 call (loaded only when SES is configured), bounded like the others. */
export async function createSesConfigurationSetApi(
  region: string,
): Promise<SesConfigurationSetApi> {
  const { SESv2Client, GetConfigurationSetCommand } = await import('@aws-sdk/client-sesv2');
  const client = new SESv2Client({
    region,
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 10_000 },
  });
  return {
    async getConfigurationSet(name) {
      await client.send(new GetConfigurationSetCommand({ ConfigurationSetName: name }));
    },
    close() {
      client.destroy();
    },
  };
}
