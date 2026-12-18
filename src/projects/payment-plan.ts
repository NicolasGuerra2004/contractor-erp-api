import { BadRequestException } from '@nestjs/common';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { IsCivilDate } from '../common/decorators/is-civil-date.decorator';
import { grossWithVat } from './billing';
import { PaymentModality } from './enums/projects-payments.enum';

export class PlannedPayment {
  @IsInt()
  @Min(0)
  @Max(2555505540)
  amount: number;
  @IsOptional()
  @IsCivilDate()
  expected_date?: string | null;
}

export function paymentCount(mode = PaymentModality.SINGLE_PAYMENT) {
  return mode === PaymentModality.DOWN_PAYMENT
    ? 2
    : mode === PaymentModality.INSTALLMENTS
      ? 3
      : 1;
}

export function paymentPlan(
  net: number,
  mode?: PaymentModality,
  requested?: PlannedPayment[],
) {
  const gross = grossWithVat(net);
  const count = paymentCount(mode);
  const payments =
    requested ??
    Array.from({ length: count }, (_, i) => ({
      amount: Math.floor(gross / count) + (i < gross % count ? 1 : 0),
      expected_date: null,
    }));
  if (
    payments.length !== count ||
    payments.some(
      (p) =>
        !p ||
        !Number.isSafeInteger(p.amount) ||
        p.amount < (count === 1 ? 0 : 1),
    ) ||
    payments.reduce((sum, p) => sum + p.amount, 0) !== gross
  )
    throw new BadRequestException(
      'Invalid payment plan for modality and total with VAT',
    );
  return payments.map(({ amount, expected_date }) => ({
    amount,
    expected_date: expected_date ?? null,
  }));
}
