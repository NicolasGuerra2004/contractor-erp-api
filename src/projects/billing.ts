import type { Invoice } from '../invoices/entities/invoice.entity';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';

export function isIssued(i: Pick<Invoice, 'sii_number' | 'status'>) {
  return i.sii_number != null && i.status !== InvoiceStatus.CANCELLED;
}

export function billingProgress(
  net: number,
  invoices: Pick<
    Invoice,
    'status' | 'sii_number' | 'total_amount' | 'pdf_path'
  >[],
) {
  const issued = invoices.filter(isIssued);
  const gross = net + Math.round((net * 19) / 100);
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
    pending_payment: Math.max(0, gross - paid),
    can_close: settled && !missing && gross === paid,
    can_close_with_adjustment:
      settled && !missing && difference !== 0 && Math.abs(difference) <= 1000,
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
