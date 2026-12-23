import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';
import { billingProgress } from './billing';
import {
  commercialPrice,
  preventsClosure,
  resolveDecision,
} from './commercial';
import type { CommercialDecisionDto } from './dto/commercial-decision.dto';

const project = { total_net: 198000 };
const invoice = {
  sii_number: 4517,
  total_amount: 196350,
  status: InvoiceStatus.PAID,
  pdf_path: 'paid.pdf',
};
const discount = {
  action: 'DISCOUNT',
  reason: 'Precio base',
  agreement_type: 'VERBAL',
  confirmed: true,
  final_total: 196350,
  expected_version: 1,
  billing_revision: 'a'.repeat(64),
} satisfies CommercialDecisionDto;

describe('Commercial decisions in gross CLP', () => {
  it.each([
    [235620, 39270, false],
    [196350, 0, true],
    [210000, 13650, false],
  ] as const)(
    'applies %i without inventing payments',
    (total, pending, canClose) => {
      const price = commercialPrice({ ...project, agreed_total: total });
      expect(price.discount).toBe(235620 - total);
      expect(
        billingProgress(project.total_net, [invoice], total),
      ).toMatchObject({
        pending_invoice: pending,
        paid: 196350,
        pending_payment: 0,
        can_close: canClose,
      });
    },
  );
  it('accepts a large reduction but never below issued invoices', () => {
    expect(resolveDecision(project, { ...discount, final_total: 1 }, 1)).toBe(
      1,
    );
    expect(() =>
      resolveDecision(project, { ...discount, final_total: 196349 }, 196350),
    ).toThrow();
    expect(() =>
      resolveDecision(project, { ...discount, final_total: 235620 }, 0),
    ).toThrow();
  });
  it('keeps the agreed balance when only the collection decision changes', () => {
    const partial = {
      ...project,
      agreed_total: 210000,
      commercial_action: 'DISCOUNT' as const,
    };
    const change = {
      ...discount,
      final_total: undefined,
      agreement_type: undefined,
    };
    expect(
      resolveDecision(partial, { ...change, action: 'COLLECT_LATER' }, 196350),
    ).toBe(210000);
    expect(
      resolveDecision(partial, { ...change, action: 'REVIEW' }, 196350),
    ).toBe(210000);
    expect(
      resolveDecision(partial, { ...change, action: 'REVERT' }, 196350),
    ).toBe(235620);
    expect(preventsClosure('REVIEW', 0)).toBe(true);
    expect(preventsClosure('COLLECT_LATER', 1)).toBe(true);
    expect(preventsClosure('COLLECT_LATER', 0)).toBe(false);
  });
  it('retains unpaid invoices and excludes drafts and cancelled invoices', () => {
    const pending = { ...invoice, status: InvoiceStatus.PENDING };
    expect(
      billingProgress(
        198000,
        [
          pending,
          { ...pending, sii_number: undefined },
          { ...invoice, status: InvoiceStatus.CANCELLED },
        ],
        196350,
      ),
    ).toMatchObject({
      issued: 1,
      pending_payment: 196350,
      pending_invoice: 0,
      paid: 0,
      can_close: false,
    });
  });
  it.each([39270, 23800, 40460, 35700, 1001, -1001, 1000, -1000, 0])(
    'keeps the minor adjustment rule for %i',
    (difference) => {
      const p = billingProgress(
        198000,
        [{ ...invoice, total_amount: 210000 - difference }],
        210000,
      );
      expect(p.can_close_with_adjustment).toBe(
        difference !== 0 && Math.abs(difference) <= 1000,
      );
      expect(p.can_close).toBe(difference === 0);
    },
  );
});
