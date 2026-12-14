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
import { LessThan, Not, QueryFailedError, Repository } from 'typeorm';
import { PaginationDto } from '../common/dto/pagination.dto';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { PaymentModality } from '../projects/enums/projects-payments.enum';
import { ProjectsService } from '../projects/projects.service';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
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

    const parsedIssueDate = new Date(issue_date);
    const resolvedDueDate = due_date
      ? new Date(due_date)
      : new Date(parsedIssueDate.getTime() + 30 * 24 * 60 * 60 * 1000);

    const resolvedPaidAt =
      status === InvoiceStatus.PAID ? (paid_at ?? new Date()) : undefined;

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

  async findAll(
    paginationDto: PaginationDto,
    projectId?: string,
    status?: InvoiceStatus,
  ): Promise<PaginatedResponse<Invoice>> {
    const { limit = 20, offset = 0 } = paginationDto;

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
    const todayStr = new Date().toISOString().split('T')[0];

    const overdueInvoices = await this.invoiceRepository.find({
      where: {
        status: InvoiceStatus.PENDING,
        due_date: LessThan(new Date(`${todayStr}T00:00:00Z`)),
      },
      relations: {
        project: {
          client: true,
        },
      },
      order: { due_date: 'ASC' },
    });

    return overdueInvoices.map((invoice) => ({
      ...invoice,
      days_overdue: this.calculateDaysOverdue(invoice.due_date, todayStr),
    }));
  }

  async findOne(term: string) {
    let invoice: Invoice | null = null;

    if (isUUID(term)) {
      invoice = await this.invoiceRepository.findOne({
        where: { id: term },
        relations: {
          project: {
            client: true,
          },
        },
      });
    } else if (!Number.isNaN(Number(term))) {
      invoice = await this.invoiceRepository.findOne({
        where: { sii_number: Number(term) },
        relations: {
          project: {
            client: true,
          },
        },
      });
    }

    if (!invoice) {
      throw new NotFoundException(`Invoice with identifier "${term}" not found`);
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
      toUpdate.credit_note_number ?? currentInvoice.credit_note_number;
    const nextCreditNoteDate =
      toUpdate.credit_note_date ?? currentInvoice.credit_note_date;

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
        targetProject.id !== currentInvoice.project.id ||
        currentInvoice.status === InvoiceStatus.CANCELLED)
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
        ? (toUpdate.paid_at ?? currentInvoice.paid_at ?? new Date())
        : toUpdate.paid_at;

    const invoice = await this.invoiceRepository.preload({
      id,
      ...toUpdate,
      ...(resolvedPaidAt !== undefined && { paid_at: resolvedPaidAt }),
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

    if (invoice.status === InvoiceStatus.PAID) {
      throw new BadRequestException(
        'Cannot delete a PAID invoice; issue a credit note and mark it as CANCELLED instead',
      );
    }

    try {
      await this.invoiceRepository.remove(invoice);
      return {
        message: `Invoice #${invoice.sii_number ?? invoice.id} deleted successfully`,
      };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private calculateDaysOverdue(dueDate: Date | string, todayStr: string): number {
    const dueStr = String(dueDate).split('T')[0];
    const dueMs = new Date(`${dueStr}T00:00:00Z`).getTime();
    const todayMs = new Date(`${todayStr}T00:00:00Z`).getTime();
    return Math.max(0, Math.floor((todayMs - dueMs) / (1000 * 60 * 60 * 24)));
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
    creditNoteDate?: Date,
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