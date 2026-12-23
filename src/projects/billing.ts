import { createHash } from 'node:crypto';
import type { Invoice } from '../invoices/entities/invoice.entity';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';

export const CLOSURE_TOLERANCE_CLP = 1000;

export function grossWithVat(net: number) {
  return net + Math.round((net * 19) / 100);
}

export function isIssued(i: Pick<Invoice, 'sii_number' | 'status'>) {
  return i.sii_number != null && i.status !== InvoiceStatus.CANCELLED;
}

export function billingRevision(
  invoices: Pick<Invoice, 'id' | 'version' | 'sii_number' | 'status'>[],
) {
  return createHash('sha256')
    .update(
      invoices
        .filter(isIssued)
        .map((i) => i.id + ':' + i.version)
        .sort()
        .join(','),
    )
    .digest('hex');
}

export function billingProgress(
  net: number,
  invoices: Pick<
    Invoice,
    'status' | 'sii_number' | 'total_amount' | 'pdf_path'
  >[],
  agreedTotal?: number | null,
) {
  const issued = invoices.filter(isIssued);
  const gross = agreedTotal ?? grossWithVat(net);
  const invoiced = issued.reduce((sum, i) => sum + i.total_amount, 0);
  const paid = issued.reduce(
    (sum, i) => sum + (i.status === InvoiceStatus.PAID ? i.total_amount : 0),
    0,
  );
  const difference = gross - paid;
  const missing = issued.filter(
    (i) => !i.pdf_path?.toLowerCase().endsWith('.pdf'),
  ).length;
  const settled =
    issued.length > 0 && issued.every((i) => i.status === InvoiceStatus.PAID);
  return {
    gross,
    invoiced,
    paid,
    difference,
    missing,
    settled,
    issued: issued.length,
    pending_invoice: Math.max(0, gross - invoiced),
    pending_payment: invoiced - paid,
    can_close: settled && !missing && gross === paid,
    can_close_with_adjustment:
      settled &&
      !missing &&
      difference !== 0 &&
      Math.abs(difference) <= CLOSURE_TOLERANCE_CLP,
  };
}

export function hasValidAdjustmentConfirmation(
  progress: ReturnType<typeof billingProgress>,
  confirmation?: { amount: number; reason: string },
) {
  return (
    progress.can_close_with_adjustment &&
    confirmation?.amount === progress.difference &&
    !!confirmation.reason.trim()
  );
}
