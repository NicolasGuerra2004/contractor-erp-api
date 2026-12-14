import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ProjectsService } from '../projects/projects.service';
import { PaymentModality } from '../projects/enums/projects-payments.enum';
import { Invoice } from './entities/invoice.entity';
import { InvoiceStatus } from './enums/invoices-status.enum';
import { InvoicesService } from './invoices.service';
import { CreateInvoiceDto } from './dto/create-invoice.dto';

describe('InvoicesService', () => {
  let service: InvoicesService;
  let invoiceRepository: {
    findOne: jest.Mock;
    remove: jest.Mock;
  };
  let projectsService: {
    findOneSimple: jest.Mock;
  };

  beforeEach(async () => {
    invoiceRepository = {
      findOne: jest.fn(),
      remove: jest.fn(),
    };
    projectsService = {
      findOneSimple: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: getRepositoryToken(Invoice), useValue: invoiceRepository },
        { provide: ProjectsService, useValue: projectsService },
      ],
    }).compile();

    service = module.get(InvoicesService);
  });

  const createDto = (
    overrides: Partial<CreateInvoiceDto> = {},
  ): CreateInvoiceDto => ({
    project_id: 'project-id',
    issue_date: new Date('2025-01-01'),
    net_amount: 100,
    iva_amount: 19,
    total_amount: 119,
    ...overrides,
  });

  it('rejects installments greater than one for single-payment projects', async () => {
    projectsService.findOneSimple.mockResolvedValue({
      payment_modality: PaymentModality.SINGLE_PAYMENT,
    });

    await expect(
      service.create(createDto({ installment_number: 2 })),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a duplicate active installment', async () => {
    projectsService.findOneSimple.mockResolvedValue({
      payment_modality: PaymentModality.INSTALLMENTS,
    });
    invoiceRepository.findOne.mockResolvedValue({ id: 'existing-invoice' });

    await expect(service.create(createDto())).rejects.toThrow(
      ConflictException,
    );
  });

  it('requires credit note number and date for cancelled invoices', async () => {
    await expect(
      service.create(createDto({ status: InvoiceStatus.CANCELLED })),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    { credit_note_number: 123 },
    { credit_note_date: new Date('2025-01-02') },
  ])(
    'requires both credit note fields when cancelling an invoice',
    async (creditNote) => {
      await expect(
        service.create(
          createDto({ status: InvoiceStatus.CANCELLED, ...creditNote }),
        ),
      ).rejects.toThrow(BadRequestException);
    },
  );

  it('rejects credit note fields for non-cancelled invoices', async () => {
    await expect(
      service.create(
        createDto({
          credit_note_number: 123,
          credit_note_date: new Date('2025-01-02'),
        }),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('does not delete a paid invoice', async () => {
    invoiceRepository.findOne.mockResolvedValue({
      id: '123e4567-e89b-12d3-a456-426614174000',
      status: InvoiceStatus.PAID,
    });

    await expect(
      service.remove('123e4567-e89b-12d3-a456-426614174000'),
    ).rejects.toThrow(BadRequestException);
    expect(invoiceRepository.remove).not.toHaveBeenCalled();
  });
});
