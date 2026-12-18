/**
 * The online fee orders' statuses and what was paid online (Payments). Pure: the screen and
 * its tests read the same rules.
 */
import type { FeeOrder } from './erp/parsers';

/** The ERP writes "success"; anything else is a payment that did not complete. */
export function orderStatus(status: string): { label: string; tone: 'safe' | 'condonation' | 'detained' | 'none' } {
  const s = status.toLowerCase();
  if (s === 'success' || s === 'successful' || s === 'paid') return { label: 'Paid', tone: 'safe' };
  if (s === 'pending' || s === 'initiated' || s === 'in progress') return { label: 'Pending', tone: 'condonation' };
  if (!s) return { label: 'Unknown', tone: 'none' };
  // The ERP writes these in lower case ("fail", "aborted").
  if (s === 'fail' || s === 'failed' || s === 'failure') return { label: 'Failed', tone: 'detained' };
  if (s === 'aborted' || s === 'abort' || s === 'cancelled' || s === 'canceled')
    return { label: s.startsWith('abort') ? 'Aborted' : 'Cancelled', tone: 'detained' };
  return { label: status.charAt(0).toUpperCase() + status.slice(1), tone: 'detained' };
}

/**
 * The orders that completed and their sum: only a successful payment counts, never one that
 * failed, was aborted or is still pending, and an order the ERP listed twice counts once.
 * This is every online payment of any kind (semester fees, hostel, exams…), not a semester's
 * tuition: that is the fee ledger's.
 */
export function paidOnline(orders: readonly FeeOrder[]): { paid: FeeOrder[]; total: number } {
  const seen = new Set<string>();
  const paid = orders.filter((o) => {
    if (orderStatus(o.status).label !== 'Paid' || seen.has(o.orderNo)) return false;
    seen.add(o.orderNo);
    return true;
  });
  return { paid, total: paid.reduce((n, o) => n + (Number.isFinite(o.amount) ? o.amount : 0), 0) };
}
