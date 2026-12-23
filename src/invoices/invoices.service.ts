import {
  type CreationContext,
  createOnce,
  duplicate,
} from '../common/utils/creation';
import { retireDocument } from '../files/retire-document';
import { FileFolder } from '../files/enums/file-folder.enum';
import { checkInvoicePolicy } from './invoice-policy';
import { ProjectStatus } from '../projects/enums/projects-status.enum';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import {
  EntityManager,
  IsNull,
  LessThan,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import {
  calculateDaysOverdue,
  getChileTodayString,
  toDateOnlyString,
} from '../common/utils/date.util';
import { parsePositiveInt } from '../common/utils/parse-positive-int.util';
import {
  checkVersion,
  checkVersionedWrite,
} from '../common/utils/version.util';
import { Project } from '../projects/entities/project.entity';
import { PaymentModality } from '../projects/enums/projects-payments.enum';
import { ProjectsService } from '../projects/projects.service';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { FindInvoicesDto } from './dto/find-invoices.dto';
import { UpdateInvoiceDto } from './dto/update-invoice.dto';
import { Invoice } from './entities/invoice.entity';
import { InvoiceStatus } from './enums/invoices-status.enum';

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger('InvoicesService');

  constructor(
    @InjectRepository(Invoice)
    private readonly invoiceRepository: Repository<Invoice>,
    private readonly projectsService: ProjectsService,
  ) {}

  async create(createInvoiceDto: CreateInvoiceDto, ctx?: CreationContext) {
    const {
      project_id,
      installment_number = 1,
      status = InvoiceStatus.PENDING,
      issue_date,
      due_date,
      paid_at,
      credit_note_number,
      credit_note_date,
      excess_confirmation,
      ...invoiceData
    } = createInvoiceDto;

    const resolvedDueDate =
      due_date ??
      toDateOnlyString(new Date(Date.parse(issue_date) + 30 * 86400000));
    const prepare = () => {
      this.validateAmounts(
        invoiceData.net_amount,
        invoiceData.iva_amount,
        invoiceData.total_amount,
      );
      this.validateCreditNoteRules(
        status,
        credit_note_number,
        credit_note_date,
        invoiceData.credit_note_reason,
      );

      this.validateDraft(invoiceData.sii_number, status, paid_at);
      this.validateDates(issue_date, resolvedDueDate, credit_note_date);
      if (invoiceData.purchase_order_number != null)
        invoiceData.purchase_order_number =
          invoiceData.purchase_order_number.trim() || undefined;
      return {
        ...invoiceData,
        project_id: project_id.toLowerCase(),
        issue_date,
        paid_at,
        credit_note_number,
        credit_note_date,
        excess_confirmation,
        status,
        installment_number,
        due_date: resolvedDueDate,
      };
    };

    try {
      return await this.invoiceRepository.manager.transaction(
        async (manager) => {
          const invoices = manager.getRepository(Invoice);
          return createOnce<Invoice>(
            manager,
            ctx,
            'invoices',
            prepare,
            (id) =>
              invoices.findOne({
                where: { id },
                relations: { project: { client: true } },
              }),
            async () => {
              const project = await this.lockOpenProject(project_id, manager);
              if (ctx && invoiceData.sii_number) {
                const existing = await invoices.findOneBy({
                  sii_number: invoiceData.sii_number,
                });
                if (existing) throw duplicate('Duplicate SII number', existing);
              }

              if (
                project.payment_modality === PaymentModality.SINGLE_PAYMENT &&
                installment_number > 1
              ) {
                throw new BadRequestException(
                  'Projects with SINGLE_PAYMENT modality only allow installment_number = 1',
                );
              }

              if (
                project.payment_modality === PaymentModality.DOWN_PAYMENT &&
                installment_number > 2
              )
                throw new BadRequestException(
                  'DOWN_PAYMENT only allows advance and balance',
                );
              await checkInvoicePolicy(
                manager,
                project,
                { ...invoiceData, status },
                excess_confirmation,
              );

              const resolvedPaidAt =
                status === InvoiceStatus.PAID
                  ? (paid_at ?? getChileTodayString())
                  : undefined;

              const invoice = invoices.create({
                ...invoiceData,
                installment_number,
                status,
                issue_date,
                due_date: resolvedDueDate,
                paid_at: resolvedPaidAt,
                credit_note_number,
                credit_note_date,
                project,
              });

              await invoices.save(invoice);
              return invoice;
            },
          );
        },
      );
    } catch (error) {
      if (
        ctx &&
        invoiceData.sii_number &&
        error instanceof QueryFailedError &&
        error.driverError.code === '23505'
      ) {
        const existing = await this.invoiceRepository.findOneBy({
          sii_number: invoiceData.sii_number,
        });
        if (existing) throw duplicate('Duplicate SII number', existing);
      }
      this.handleDBExceptions(error);
    }
  }

  private async lockOpenProject(id: string, manager: EntityManager) {
    const project = await this.projectsService.findOneSimple(
      id,
      manager.getRepository(Project),
      true,
    );
    if (project.status === ProjectStatus.PAID)
      throw new BadRequestException(
        'Reopen paid project before changing invoices',
      );
    return project;
  }

  async findAll(query: FindInvoicesDto): Promise<PaginatedResponse<Invoice>> {
    const { limit = 20, offset = 0, projectId, status } = query;

    const [data, total] = await this.invoiceRepository.findAndCount({
      where: {
        ...(projectId && { project: { id: projectId } }),
        ...(status && { status }),
      },
      relations: {
        project: {
          client: true,
        },
      },
      take: limit,
      skip: offset,
      order: { issue_date: 'DESC', id: 'ASC' },
    });

    return {
      data,
      meta: {
        total,
        limit,
        offset,
      },
    };
  }

  async findOverdue() {
    const todayStr = getChileTodayString();

    const overdueInvoices = await this.invoiceRepository.find({
      where: {
        status: InvoiceStatus.PENDING,
        due_date: LessThan(todayStr),
        sii_number: Not(IsNull()),
      },
      relations: {
        project: {
          client: true,
        },
      },
      order: { due_date: 'ASC' },
    });

    return overdueInvoices.map(({ due_date, ...invoice }) => ({
      ...invoice,
      due_date,
      days_overdue: calculateDaysOverdue(due_date, todayStr),
    }));
  }

  async findOne(term: string, repository = this.invoiceRepository) {
    const siiNumber = parsePositiveInt(term);
    const invoice =
      isUUID(term) || siiNumber !== null
        ? await repository.findOne({
            where:
              siiNumber !== null ? { sii_number: siiNumber } : { id: term },
            relations: { project: { client: true } },
          })
        : null;

    if (!invoice) {
      throw new NotFoundException(
        `Invoice with identifier "${term}" not found`,
      );
    }

    return invoice;
  }

  async update(id: string, updateInvoiceDto: UpdateInvoiceDto) {
    try {
      return await this.invoiceRepository.manager.transaction((manager) =>
        this.updateInTransaction(id, updateInvoiceDto, manager),
      );
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private async updateInTransaction(
    id: string,
    {
      expected_version,
      project_id,
      excess_confirmation,
      ...toUpdate
    }: UpdateInvoiceDto,
    manager: EntityManager,
  ) {
    const invoices = manager.getRepository(Invoice);
    const currentInvoice = await this.findOne(id, invoices);
    checkVersion(currentInvoice.version, expected_version);

    const nextStatus = toUpdate.status ?? currentInvoice.status;
    const nextNet = toUpdate.net_amount ?? currentInvoice.net_amount;
    const nextIva = toUpdate.iva_amount ?? currentInvoice.iva_amount;
    const nextTotal = toUpdate.total_amount ?? currentInvoice.total_amount;
    const nextInstallment =
      toUpdate.installment_number ?? currentInvoice.installment_number;
    const nextCreditNoteNumber =
      toUpdate.credit_note_number !== undefined
        ? toUpdate.credit_note_number
        : currentInvoice.credit_note_number;
    const nextCreditNoteDate =
      toUpdate.credit_note_date !== undefined
        ? toUpdate.credit_note_date
        : currentInvoice.credit_note_date;

    if (
      currentInvoice.status === InvoiceStatus.CANCELLED &&
      (nextStatus !== InvoiceStatus.CANCELLED ||
        nextNet !== currentInvoice.net_amount ||
        nextIva !== currentInvoice.iva_amount ||
        nextTotal !== currentInvoice.total_amount ||
        (project_id !== undefined && project_id !== currentInvoice.project.id))
    ) {
      throw new BadRequestException(
        'Cannot change the status, amounts or project of a cancelled invoice',
      );
    }

    if (currentInvoice.sii_number != null && toUpdate.sii_number === null) {
      throw new BadRequestException('Cannot clear an assigned SII number');
    }

    this.validateDraft(
      toUpdate.sii_number ?? currentInvoice.sii_number,
      nextStatus,
      toUpdate.paid_at,
    );
    this.validateDates(
      toUpdate.issue_date ?? currentInvoice.issue_date,
      toUpdate.due_date ?? currentInvoice.due_date,
      nextCreditNoteDate,
    );

    this.validateAmounts(nextNet, nextIva, nextTotal);
    this.validateCreditNoteRules(
      nextStatus,
      nextCreditNoteNumber,
      nextCreditNoteDate,
      toUpdate.credit_note_reason !== undefined
        ? toUpdate.credit_note_reason
        : currentInvoice.credit_note_reason,
    );

    const targetId = project_id ?? currentInvoice.project.id;
    let targetProject = currentInvoice.project;
    // A consistent lock order also covers moving an invoice between two projects.
    for (const key of [
      ...new Set([currentInvoice.project.id, targetId]),
    ].sort()) {
      const locked = await this.lockOpenProject(key, manager);
      if (key === targetId) targetProject = locked;
    }

    if (
      targetProject.payment_modality === PaymentModality.SINGLE_PAYMENT &&
      nextInstallment > 1
    ) {
      throw new BadRequestException(
        'Projects with SINGLE_PAYMENT modality only allow installment_number = 1',
      );
    }

    // Keep historical third installments editable, but do not assign new invoices to one.
    if (
      targetProject.payment_modality === PaymentModality.DOWN_PAYMENT &&
      nextInstallment > 2 &&
      (nextInstallment !== currentInvoice.installment_number ||
        targetProject.id !== currentInvoice.project.id)
    )
      throw new BadRequestException(
        'DOWN_PAYMENT only allows advance and balance',
      );

    if (toUpdate.purchase_order_number != null) {
      toUpdate.purchase_order_number = toUpdate.purchase_order_number.trim();
      if (!toUpdate.purchase_order_number)
        throw new BadRequestException('Invalid order number');
    }
    await checkInvoicePolicy(
      manager,
      targetProject,
      {
        status: nextStatus,
        total_amount: nextTotal,
        sii_number: toUpdate.sii_number ?? currentInvoice.sii_number,
        purchase_order_number:
          toUpdate.purchase_order_number === undefined
            ? currentInvoice.purchase_order_number
            : toUpdate.purchase_order_number,
      },
      excess_confirmation,
      currentInvoice,
    );

    const resolvedPaidAt =
      nextStatus === InvoiceStatus.PAID
        ? (toUpdate.paid_at ?? currentInvoice.paid_at ?? getChileTodayString())
        : nextStatus === InvoiceStatus.PENDING
          ? null
          : currentInvoice.paid_at;

    const result = await invoices.update(
      { id, version: expected_version, status: currentInvoice.status },
      {
        ...toUpdate,
        paid_at: resolvedPaidAt,
        ...(project_id && { project: { id: project_id } }),
        version: expected_version + 1,
      },
    );
    checkVersionedWrite(result);
    return this.findOne(id, invoices);
  }

  async remove(id: string, expectedVersion: number, actor: string) {
    const invoice = await this.findOne(id);
    checkVersion(invoice.version, expectedVersion);

    if (
      invoice.status !== InvoiceStatus.PENDING ||
      invoice.sii_number != null
    ) {
      throw new BadRequestException(
        'Only pending invoices without an SII number can be deleted',
      );
    }

    await this.invoiceRepository.manager.transaction(async (manager) => {
      const result = await manager.getRepository(Invoice).delete({
        id,
        version: expectedVersion,
        status: InvoiceStatus.PENDING,
        sii_number: IsNull(),
      });
      checkVersionedWrite(result);
      await retireDocument(
        manager,
        FileFolder.INVOICES,
        id,
        invoice.pdf_path,
        actor,
      );
    });
    return { message: `Invoice #${id} deleted successfully` };
  }

  private validateDraft(
    siiNumber: number | null | undefined,
    status: InvoiceStatus,
    paidAt?: string | null,
  ) {
    if (
      siiNumber == null &&
      (status !== InvoiceStatus.PENDING || paidAt != null)
    ) {
      throw new BadRequestException(
        'A draft invoice requires an SII number before payment or cancellation',
      );
    }
  }

  private validateDates(
    issueDate: Date | string,
    dueDate: Date | string,
    creditNoteDate?: Date | string,
  ) {
    const issued = toDateOnlyString(issueDate);
    if (toDateOnlyString(dueDate) < issued) {
      throw new BadRequestException('due_date cannot precede issue_date');
    }
    if (creditNoteDate && toDateOnlyString(creditNoteDate) < issued) {
      throw new BadRequestException(
        'credit_note_date cannot precede issue_date',
      );
    }
  }

  private validateAmounts(
    netAmount: number,
    ivaAmount: number,
    totalAmount: number,
  ) {
    if (netAmount + ivaAmount !== totalAmount) {
      throw new BadRequestException(
        `Invoice total_amount (${totalAmount}) must equal net_amount (${netAmount}) + iva_amount (${ivaAmount})`,
      );
    }
  }

  private validateCreditNoteRules(
    status: InvoiceStatus,
    creditNoteNumber?: number,
    creditNoteDate?: Date | string,
    creditNoteReason?: string,
  ) {
    if (status === InvoiceStatus.CANCELLED) {
      if (!creditNoteNumber || !creditNoteDate) {
        throw new BadRequestException(
          'credit_note_number and credit_note_date are required when cancelling an invoice',
        );
      }
    } else if (
      creditNoteNumber != null ||
      creditNoteDate != null ||
      creditNoteReason != null
    ) {
      throw new BadRequestException(
        'Credit note fields can only be set when invoice status is CANCELLED',
      );
    }
  }

  private handleDBExceptions(error: unknown): never {
    if (error instanceof HttpException) throw error;
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string };

      if (driverError?.code === '23505') {
        throw new ConflictException('Duplicate SII number');
      }
    }

    this.logger.error('Invoice database operation failed');
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}
