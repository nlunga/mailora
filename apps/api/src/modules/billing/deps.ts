import type { AppConfig } from '../../config.js';
import type { JobSender } from '../../jobs/queue.js';
import { secretBoxFromConfig } from '../../lib/secret-box.js';
import { createPaystackProvider, FakeBillingProvider, type BillingProvider } from './provider.js';
import type { BillingDeps } from './service.js';

type BillingConfig = Pick<
  AppConfig,
  | 'BILLING_PROVIDER'
  | 'PAYSTACK_SECRET_KEY'
  | 'BILLING_VAT_RATE'
  | 'BILLING_SELLER_NAME'
  | 'BILLING_SELLER_ADDRESS'
  | 'BILLING_SELLER_VAT_NUMBER'
  | 'BILLING_SELLER_EMAIL'
  | 'DATA_ENCRYPTION_KEY'
  | 'DATA_ENCRYPTION_KEY_PREVIOUS'
> & { appOrigin: string };

export function createBillingProvider(config: BillingConfig): BillingProvider {
  if (config.BILLING_PROVIDER === 'paystack') {
    if (!config.PAYSTACK_SECRET_KEY) throw new Error('PAYSTACK_SECRET_KEY must be set');
    return createPaystackProvider({ secretKey: config.PAYSTACK_SECRET_KEY });
  }
  return new FakeBillingProvider(config.appOrigin);
}

export function createBillingDeps(
  config: BillingConfig,
  options: { jobs?: JobSender; log: BillingDeps['log']; provider?: BillingProvider },
): BillingDeps {
  return {
    provider: options.provider ?? createBillingProvider(config),
    secretBox: secretBoxFromConfig({ ...config, APP_ORIGIN: config.appOrigin }),
    appOrigin: config.appOrigin,
    vatRate: config.BILLING_VAT_RATE,
    seller: {
      name: config.BILLING_SELLER_NAME,
      address: config.BILLING_SELLER_ADDRESS ?? null,
      vatNumber: config.BILLING_SELLER_VAT_NUMBER ?? null,
      email: config.BILLING_SELLER_EMAIL ?? null,
    },
    jobs: options.jobs,
    log: options.log,
  };
}
