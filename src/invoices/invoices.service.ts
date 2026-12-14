import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { LessThan, Repository } from 'typeorm';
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
    const { project_id, ...invoiceData } = createInvoiceDto;

    const project = await this.projectsService.findOne(project_id);

    const installment = invoiceData.installment_number ?? 1;
    const existingInstallment = await this.invoiceRepository.findOne({
      where: {
        project: { id: project.id },
        installment_number: installment,
      },
    });

    if (
      existingInstallment &&
      existingInstallment.status !== InvoiceStatus.CANCELLED
    ) {
      throw new BadRequestException(
        `Installment #${installment} already exists for project sheet #${project.sheet}`,
      );
    }

    if (
      invoiceData.status === InvoiceStatus.CANCELLED &&
      !invoiceData.credit_note_number
    ) {
      throw new BadRequestException(
        'A credit_note_number is required when creating a cancelled invoice',
      );
    }

    try {
      const invoice = this.invoiceRepository.create({
        ...invoiceData,
        installment_number: installment,
        project,
      });

      await this.invoiceRepository.save(invoice);
      return invoice;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(projectId?: string, status?: InvoiceStatus) {
    return this.invoiceRepository.find({
      where: {
        ...(projectId && { project: { id: projectId } }),
        ...(status && { status }),
      },
      relations: {
        project: {
          client: true,
        },
      },
      order: { issue_date: 'DESC' },
    });
  }

  async findOverdue() {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    return this.invoiceRepository.find({
      where: {
        status: InvoiceStatus.PENDING,
        issue_date: LessThan(thirtyDaysAgo),
      },
      relations: {
        project: {
          client: true,
        },
      },
      order: { issue_date: 'ASC' },
    });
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
    const nextCreditNote =
      toUpdate.credit_note_number ?? currentInvoice.credit_note_number;

    if (nextStatus === InvoiceStatus.CANCELLED && !nextCreditNote) {
      throw new BadRequestException(
        'A credit_note_number is required to cancel an invoice',
      );
    }

    const invoice = await this.invoiceRepository.preload({
      id,
      ...toUpdate,
      ...(toUpdate.credit_note_number &&
        !toUpdate.status && { status: InvoiceStatus.CANCELLED }),
    });

    if (!invoice) {
      throw new NotFoundException(`Invoice with id "${id}" not found`);
    }

    if (project_id) {
      invoice.project = await this.projectsService.findOne(project_id);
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

    try {
      await this.invoiceRepository.remove(invoice);
      return {
        message: `Invoice "${invoice.sii_number ?? invoice.id}" deleted successfully`,
      };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private handleDBExceptions(error: any): never {
    if (error.code === '23505') {
      throw new BadRequestException(error.detail);
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}