import { Link, useParams } from 'react-router';
import { formatRand } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Spinner } from '../../components/ui/Spinner';
import { useCan } from '../auth/session';
import { useInvoice } from './api';
import { formatDate } from './BillingPage';

/** A printable invoice (ADR-0016): seller and buyer as they were when issued. */
export default function InvoicePage() {
  const { id } = useParams();
  const canRead = useCan('billing:read');
  const invoice = useInvoice(canRead ? id : undefined);

  if (!canRead)
    return <Alert tone="info">Ask an owner of this organisation for its invoices.</Alert>;
  if (invoice.isPending) return <Spinner className="h-6 w-6" label="Loading invoice" />;
  if (invoice.isError) {
    return (
      <Alert tone="danger">
        This invoice could not be found.{' '}
        <Link to="/app/settings/billing" className="underline">
          Back to billing
        </Link>
      </Alert>
    );
  }
  const i = invoice.data;
  const vatPercent = Math.round(i.vatRate * 1000) / 10;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 print:hidden">
        <Link to="/app/settings/billing" className="text-sm text-brand-700 hover:underline">
          Back to billing
        </Link>
        <Button variant="secondary" size="sm" onClick={() => window.print()}>
          Print or save as PDF
        </Button>
      </div>
      <Card className="p-8 print:border-0 print:shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div>
            <h1 className="text-2xl font-semibold text-ink-900">
              {i.vatMinor > 0 ? 'Tax invoice' : 'Invoice'} {i.number}
            </h1>
            <p className="mt-1 text-sm text-ink-600">
              Issued {formatDate(i.paidAt ?? i.createdAt)}
            </p>
          </div>
          <Badge tone={i.status === 'paid' ? 'success' : 'danger'}>
            {i.status === 'paid' ? 'Paid' : 'Failed'}
          </Badge>
        </div>

        <div className="mt-8 grid gap-6 sm:grid-cols-2">
          <section aria-labelledby="seller">
            <h2 id="seller" className="text-xs font-semibold uppercase tracking-wide text-ink-500">
              From
            </h2>
            <p className="mt-1 font-medium text-ink-900">{i.seller.name}</p>
            {i.seller.address && (
              <p className="whitespace-pre-line text-sm text-ink-700">{i.seller.address}</p>
            )}
            {i.seller.vatNumber && (
              <p className="text-sm text-ink-700">VAT number {i.seller.vatNumber}</p>
            )}
            {i.seller.email && <p className="text-sm text-ink-700">{i.seller.email}</p>}
          </section>
          <section aria-labelledby="buyer">
            <h2 id="buyer" className="text-xs font-semibold uppercase tracking-wide text-ink-500">
              To
            </h2>
            <p className="mt-1 font-medium text-ink-900">{i.buyer.name}</p>
            {i.buyer.address && (
              <p className="whitespace-pre-line text-sm text-ink-700">{i.buyer.address}</p>
            )}
            {i.buyer.vatNumber && (
              <p className="text-sm text-ink-700">VAT number {i.buyer.vatNumber}</p>
            )}
          </section>
        </div>

        <table className="mt-8 w-full text-left text-sm">
          <thead className="border-b border-ink-200 text-ink-500">
            <tr>
              <th className="py-2 font-medium">Description</th>
              <th className="py-2 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-ink-100">
              <td className="py-3 text-ink-800">
                Mailora {i.planName} plan
                {i.periodStart && i.periodEnd && (
                  <span className="block text-ink-500">
                    {formatDate(i.periodStart)} to {formatDate(i.periodEnd)}
                  </span>
                )}
              </td>
              <td className="py-3 text-right tabular-nums text-ink-800">
                {formatRand(i.totalMinor)}
              </td>
            </tr>
          </tbody>
          <tfoot className="text-ink-700">
            {i.vatMinor > 0 && (
              <>
                <tr>
                  <td className="pt-3 text-right">Excluding VAT</td>
                  <td className="pt-3 text-right tabular-nums">{formatRand(i.netMinor)}</td>
                </tr>
                <tr>
                  <td className="text-right">VAT ({vatPercent}%)</td>
                  <td className="text-right tabular-nums">{formatRand(i.vatMinor)}</td>
                </tr>
              </>
            )}
            <tr className="font-semibold text-ink-900">
              <td className="pt-2 text-right">Total ({i.currency})</td>
              <td className="pt-2 text-right tabular-nums">{formatRand(i.totalMinor)}</td>
            </tr>
          </tfoot>
        </table>
        {i.reference && (
          <p className="mt-8 text-xs text-ink-500">Payment reference {i.reference}</p>
        )}
      </Card>
    </div>
  );
}
