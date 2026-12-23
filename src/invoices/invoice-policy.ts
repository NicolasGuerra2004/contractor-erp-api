import { BadRequestException, ConflictException } from '@nestjs/common';
import { EntityManager, IsNull, Not } from 'typeorm';
import { grossWithVat } from '../projects/billing';
import { Project } from '../projects/entities/project.entity';
import { ProjectOrder } from '../projects/entities/project-order.entity';
import { ExcessConfirmation } from './dto/create-invoice.dto';
import { Invoice } from './entities/invoice.entity';
import { InvoiceStatus } from './enums/invoices-status.enum';

export function issueOrderProblem(
  required: boolean | null,
  issued: boolean,
  number: string | undefined,
  registered: boolean,
) {
  if (number && !registered)
    return {
      code: 'INVALID_ORDER',
      message: 'Selecciona una OC registrada en este folio.',
    };
  if (!number && issued && required)
    return {
      code: 'ORDER_REQUIRED',
      message: 'Registra y selecciona la OC del folio antes de emitir.',
    };
}

// Call only after locking the destination project. Every writer uses that same lock.
export async function checkInvoicePolicy(
  manager: EntityManager,
  project: Project,
  next: Pick<
    Invoice,
    'purchase_order_number' | 'sii_number' | 'status' | 'total_amount'
  >,
  confirmation?: ExcessConfirmation,
  original?: Invoice,
) {
  const issued =
    next.sii_number != null && next.status !== InvoiceStatus.CANCELLED;
  const newIssue =
    !original ||
    (issued && !original.sii_number) ||
    project.id !== original.project.id;
  const number = next.purchase_order_number;
  // Keep historical free-text references until the link changes or the draft is issued.
  if (newIssue || number !== original?.purchase_order_number) {
    const registered =
      !!number &&
      (await manager
        .getRepository(ProjectOrder)
        .existsBy({ project: { id: project.id }, number }));
    const problem = issueOrderProblem(
      project.requires_order,
      issued,
      number,
      registered,
    );
    if (problem) throw new BadRequestException(problem);
  }
  if (!issued || (!newIssue && original?.total_amount === next.total_amount))
    return;
  const previous =
    (await manager.getRepository(Invoice).sum('total_amount', {
      project: { id: project.id },
      status: Not(InvoiceStatus.CANCELLED),
      sii_number: Not(IsNull()),
      ...(original && { id: Not(original.id) }),
    })) ?? 0;
  const budget = project.agreed_total ?? grossWithVat(project.total_net);
  const total = previous + next.total_amount;
  if (
    total > budget &&
    (confirmation?.project_id !== project.id ||
      confirmation.budget !== budget ||
      confirmation.previous !== previous ||
      confirmation.total !== total)
  ) {
    throw new ConflictException({
      code: 'BILLING_EXCESS',
      message:
        project.agreed_total == null
          ? 'El total facturado supera el presupuesto con IVA.'
          : 'El total facturado supera el precio final acordado con IVA.',
      calculation: { project_id: project.id, budget, previous, total },
    });
  }
}
