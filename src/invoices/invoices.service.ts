import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { IsNull, LessThan, Not, QueryFailedError, Repository } from 'typeorm';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import {
  calculateDaysOverdue,
  getChileTodayString,
  toDateOnlyString,
} from '../common/utils/date.util';
import { parsePositiveInt } from '../common/utils/parse-positive-int.util';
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

  async create(createInvoiceDto: CreateInvoiceDto) {
    const {
      project_id,
      installment_number = 1,
      status = InvoiceStatus.PENDING,
      issue_date,
      due_date,
      paid_at,
      credit_note_number,
      credit_note_date,
      ...invoiceData
    } = createInvoiceDto;

    this.validateAmounts(
      invoiceData.net_amount,
      invoiceData.iva_amount,
      invoiceData.total_amount,
    );
    this.validateCreditNoteRules(status, credit_note_number, credit_note_date);

    const parsedIssueDate = new Date(issue_date);
    const resolvedDueDate =
      due_date ?? new Date(parsedIssueDate.getTime() + 30 * 86400000);
    this.validateDates(parsedIssueDate, resolvedDueDate, credit_note_date);

    const project = await this.projectsService.findOneSimple(project_id);

    if (
      project.payment_modality === PaymentModality.SINGLE_PAYMENT &&
      installment_number > 1
    ) {
      throw new BadRequestException(
        'Projects with SINGLE_PAYMENT modality only allow installment_number = 1',
      );
    }

    if (status !== InvoiceStatus.CANCELLED) {
      const existingInstallment = await this.invoiceRepository.findOne({
        where: {
          project: { id: project_id },
          installment_number,
          status: Not(InvoiceStatus.CANCELLED),
        },
      });

      if (existingInstallment) {
        throw new ConflictException(
          `Active invoice for installment #${installment_number} already exists on this project`,
        );
      }
    }

    const resolvedPaidAt =
      status === InvoiceStatus.PAID
        ? (paid_at ?? new Date(getChileTodayString()))
        : undefined;

    try {
      const invoice = this.invoiceRepository.create({
        ...invoiceData,
        installment_number,
        status,
        issue_date: parsedIssueDate,
        due_date: resolvedDueDate,
        paid_at: resolvedPaidAt,
        credit_note_number,
        credit_note_date,
        project,
      });

      await this.invoiceRepository.save(invoice);
      return invoice;
    } catch (error) {
      this.handleDBExceptions(error);
    }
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
      order: { issue_date: 'DESC' },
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

  async findOne(term: string) {
    const siiNumber = parsePositiveInt(term);
    const invoice =
      isUUID(term) || siiNumber !== null
        ? await this.invoiceRepository.findOne({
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
    const { project_id, ...toUpdate } = updateInvoiceDto;

    const currentInvoice = await this.findOne(id);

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
    );

    const targetProject = project_id
      ? await this.projectsService.findOneSimple(project_id)
      : currentInvoice.project;

    if (
      targetProject.payment_modality === PaymentModality.SINGLE_PAYMENT &&
      nextInstallment > 1
    ) {
      throw new BadRequestException(
        'Projects with SINGLE_PAYMENT modality only allow installment_number = 1',
      );
    }

    if (
      nextStatus !== InvoiceStatus.CANCELLED &&
      (nextInstallment !== currentInvoice.installment_number ||
        targetProject.id !== currentInvoice.project.id)
    ) {
      const duplicate = await this.invoiceRepository.findOne({
        where: {
          project: { id: targetProject.id },
          installment_number: nextInstallment,
          status: Not(InvoiceStatus.CANCELLED),
        },
      });

      if (duplicate && duplicate.id !== id) {
        throw new ConflictException(
          `Active invoice for installment #${nextInstallment} already exists on this project`,
        );
      }
    }

    const resolvedPaidAt =
      nextStatus === InvoiceStatus.PAID
        ? (toUpdate.paid_at ??
          currentInvoice.paid_at ??
          new Date(getChileTodayString()))
        : nextStatus === InvoiceStatus.PENDING
          ? null
          : currentInvoice.paid_at;

    const invoice = await this.invoiceRepository.preload({
      id,
      ...toUpdate,
      paid_at: resolvedPaidAt,
      ...(project_id && { project: targetProject }),
    });

    if (!invoice) {
      throw new NotFoundException(`Invoice with id "${id}" not found`);
    }

    try {
      await this.invoiceRepository.save(invoice);
      return this.findOne(id);
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async remove(id: string) {
    const invoice = await this.findOne(id);

    if (
      invoice.status !== InvoiceStatus.PENDING ||
      invoice.sii_number != null
    ) {
      throw new BadRequestException(
        'Only pending invoices without an SII number can be deleted',
      );
    }

    const result = await this.invoiceRepository.delete({
      id,
      status: InvoiceStatus.PENDING,
      sii_number: IsNull(),
    });
    if (!result.affected) {
      throw new ConflictException('Invoice is no longer eligible for deletion');
    }
    return { message: `Invoice #${id} deleted successfully` };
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
  ) {
    if (status === InvoiceStatus.CANCELLED) {
      if (!creditNoteNumber || !creditNoteDate) {
        throw new BadRequestException(
          'credit_note_number and credit_note_date are required when cancelling an invoice',
        );
      }
    } else if (creditNoteNumber || creditNoteDate) {
      throw new BadRequestException(
        'credit_note_number and credit_note_date can only be set when invoice status is CANCELLED',
      );
    }
  }

  private handleDBExceptions(error: unknown): never {
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string };

      if (driverError?.code === '23505') {
        throw new ConflictException(
          'Duplicate SII number or active installment for this project',
        );
      }
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}
