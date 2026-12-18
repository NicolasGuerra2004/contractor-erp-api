import { billingProgress, hasValidAdjustmentConfirmation } from './billing';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';

const paid = {
  sii_number: 1,
  total_amount: 119,
  status: InvoiceStatus.PAID,
  pdf_path: 'invoice.pdf',
};
describe('Financial closure', () => {
  it('includes VAT rounded to pesos and ignores cancelled invoices and drafts', () => {
    const progress = billingProgress(100, [
      paid,
      { ...paid, status: InvoiceStatus.CANCELLED },
      { ...paid, status: InvoiceStatus.PENDING, sii_number: undefined },
    ]);
    expect(progress).toMatchObject({
      paid: 119,
      invoiced: 119,
      issued: 1,
      can_close: true,
    });
    expect(billingProgress(50, []).gross).toBe(60);
  });
  it.each([
    [],
    [{ ...paid, total_amount: 118 }],
    [{ ...paid, total_amount: 120 }],
    [{ ...paid, pdf_path: 'scan.jpg' }],
    [{ ...paid, status: InvoiceStatus.PENDING }],
  ])('rejects incomplete or excessive payments %#', (...items) => {
    expect(billingProgress(100, items).can_close).toBe(false);
  });

  it.each([-1000, -500, -1, 1, 500, 1000])(
    'allows a confirmed closure candidate for a difference of %i pesos',
    (difference) => {
      const progress = billingProgress(1000, [
        { ...paid, total_amount: 1190 - difference },
      ]);
      expect(progress).toMatchObject({
        difference,
        can_close: false,
        can_close_with_adjustment: true,
      });
    },
  );

  it.each([-1001, 1001])(
    'rejects an adjustment candidate for a difference of %i pesos',
    (difference) => {
      const progress = billingProgress(1000, [
        { ...paid, total_amount: 1190 - difference },
      ]);
      expect(progress.can_close_with_adjustment).toBe(false);
    },
  );

  it('requires an exact signed amount and a reason for accepting an adjustment', () => {
    const progress = billingProgress(1000, [{ ...paid, total_amount: 690 }]);
    expect(progress.difference).toBe(500);
    expect(
      hasValidAdjustmentConfirmation(progress, { amount: 500, reason: 'Acordado' }),
    ).toBe(true);
    expect(
      hasValidAdjustmentConfirmation(progress, { amount: -500, reason: 'Acordado' }),
    ).toBe(false);
    expect(
      hasValidAdjustmentConfirmation(progress, { amount: 500, reason: '  ' }),
    ).toBe(false);
    expect(hasValidAdjustmentConfirmation(progress)).toBe(false);
  });
});
