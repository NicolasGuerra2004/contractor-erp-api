import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  type billingProgress,
  CLOSURE_TOLERANCE_CLP,
  grossWithVat,
} from './billing';
import type { CommercialDecisionDto } from './dto/commercial-decision.dto';
import type { Project } from './entities/project.entity';

type Terms = Pick<Project, 'total_net' | 'agreed_total' | 'commercial_action'>;

export function commercialPrice(project: Terms) {
  const original_total = grossWithVat(project.total_net);
  const final_total = project.agreed_total ?? original_total;
  return {
    original_total,
    final_total,
    discount: original_total - final_total,
    action: project.commercial_action ?? null,
  };
}

export function resolveDecision(
  project: Terms,
  dto: CommercialDecisionDto,
  invoiced: number,
) {
  const { original_total, final_total: previous } = commercialPrice(project);
  if (dto.action === 'DISCOUNT') {
    if (dto.final_total === undefined || dto.final_total >= original_total)
      throw new BadRequestException(
        'Indica un precio inferior al presupuesto original con IVA.',
      );
    if (dto.final_total < invoiced)
      throw new ConflictException({
        code: 'BELOW_INVOICED',
        message:
          'Corrige primero las facturas emitidas. El precio acordado no puede ser menor que lo facturado.',
        invoiced,
      });
    return dto.final_total;
  }
  if (dto.final_total !== undefined || dto.agreement_type !== undefined)
    throw new BadRequestException(
      'El precio y el tipo de acuerdo corresponden solo a una rebaja.',
    );
  if (dto.action === 'REVERT') {
    if (!project.commercial_action)
      throw new ConflictException('No hay una decisión vigente para revertir.');
    return original_total;
  }
  if (
    !original_total ||
    previous === invoiced ||
    (dto.action === 'COLLECT_LATER' && previous < invoiced)
  )
    throw new BadRequestException(
      'Revisa la diferencia pendiente de facturación.',
    );
  return previous;
}

export function closureIssues(
  progress: ReturnType<typeof billingProgress>,
  action: Project['commercial_action'],
) {
  const issues: { code: string; message: string }[] = [];
  if (!progress.issued)
    issues.push({ code: 'NO_ISSUED_INVOICE', message: 'No issued invoice' });
  else if (!progress.settled)
    issues.push({ code: 'UNPAID_INVOICE', message: 'Unpaid issued invoice' });
  if (progress.missing)
    issues.push({
      code: 'INVOICE_PDF',
      message: 'Paid project invoice PDF unavailable',
    });
  if (preventsClosure(action, progress.difference))
    issues.push({
      code: 'COMMERCIAL_PENDING',
      message:
        'Resuelve la revisión o el saldo que decidiste cobrar antes de cerrar.',
    });
  if (progress.settled && Math.abs(progress.difference) > CLOSURE_TOLERANCE_CLP)
    issues.push({
      code: 'OUTSIDE_TOLERANCE',
      message: 'Billing difference exceeds tolerance',
    });
  return issues;
}

export function preventsClosure(
  action: Project['commercial_action'],
  difference: number,
) {
  return action === 'REVIEW' || (action === 'COLLECT_LATER' && difference > 0);
}
