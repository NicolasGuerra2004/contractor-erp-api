import { BadRequestException, NotFoundException } from '@nestjs/common';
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
    delete: jest.Mock;
    update: jest.Mock;
    manager: { transaction: jest.Mock };
    sum: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
  };
  let projectsService: {
    findOneSimple: jest.Mock;
  };

  beforeEach(async () => {
    invoiceRepository = {
      findOne: jest.fn(),
      delete: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: {
        transaction: jest.fn((run) =>
          run({ getRepository: () => invoiceRepository }),
        ),
      },
      sum: jest.fn().mockResolvedValue(0),
      create: jest.fn((data) => data),
      save: jest.fn(),
      find: jest.fn(),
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
    sii_number: 1,
    issue_date: '2025-01-01',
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

  it('allows multiple issued invoices in the same installment', async () => {
    projectsService.findOneSimple.mockResolvedValue({
      id: 'project-id',
      total_net: 200,
      payment_modality: PaymentModality.SINGLE_PAYMENT,
    });
    invoiceRepository.sum.mockResolvedValue(119);
    await expect(service.create(createDto())).resolves.toMatchObject({
      installment_number: 1,
    });
    expect(invoiceRepository.save).toHaveBeenCalledTimes(1);
  });

  it('requires credit note number and date for cancelled invoices', async () => {
    await expect(
      service.create(createDto({ status: InvoiceStatus.CANCELLED })),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([{ credit_note_number: 123 }, { credit_note_date: '2025-01-02' }])(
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
          credit_note_date: '2025-01-02',
        }),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  const id = '123e4567-e89b-12d3-a456-426614174000';
  const existing = {
    id,
    version: 1,
    sii_number: 1,
    installment_number: 1,
    status: InvoiceStatus.PAID,
    issue_date: '2025-01-01',
    net_amount: 100,
    iva_amount: 19,
    total_amount: 119,
    due_date: '2025-01-31',
    paid_at: '2025-01-15',
    project: {
      id: 'project-id',
      payment_modality: PaymentModality.SINGLE_PAYMENT,
    },
  };

  it.each([
    { due_date: '2024-12-31' },
    {
      status: InvoiceStatus.CANCELLED,
      credit_note_number: 1,
      credit_note_date: '2024-12-31',
    },
  ])(
    'rejects dates earlier than the issue date on create and patch',
    async (fields) => {
      await expect(service.create(createDto(fields))).rejects.toThrow(
        BadRequestException,
      );
      invoiceRepository.findOne.mockResolvedValue(existing);
      await expect(
        service.update(id, { ...fields, expected_version: 1 }),
      ).rejects.toThrow(BadRequestException);
      expect(invoiceRepository.update).not.toHaveBeenCalled();
    },
  );

  it('checks unchanged due dates against a new issue date', async () => {
    invoiceRepository.findOne.mockResolvedValue(existing);
    await expect(
      service.update(id, {
        expected_version: 1,
        issue_date: '2025-02-01',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('clears the stored payment date when a paid invoice returns to pending', async () => {
    projectsService.findOneSimple.mockResolvedValue(existing.project);
    invoiceRepository.findOne.mockResolvedValue(existing);
    await service.update(id, {
      expected_version: 1,
      status: InvoiceStatus.PENDING,
    });
    expect(invoiceRepository.update).toHaveBeenCalledWith(
      { id, version: 1, status: InvoiceStatus.PAID },
      expect.objectContaining({
        status: InvoiceStatus.PENDING,
        paid_at: null,
        version: 2,
      }),
    );
  });

  it.each([
    { status: InvoiceStatus.PAID },
    { status: InvoiceStatus.PENDING },
    { net_amount: 200, total_amount: 219 },
    { project_id: 'other' },
  ])('keeps cancelled invoices immutable for %j', async (fields) => {
    invoiceRepository.findOne.mockResolvedValue({
      ...existing,
      status: InvoiceStatus.CANCELLED,
      credit_note_number: 1,
      credit_note_date: '2025-01-02',
    });
    await expect(
      service.update(id, { ...fields, expected_version: 1 }),
    ).rejects.toThrow(BadRequestException);
    expect(invoiceRepository.update).not.toHaveBeenCalled();
  });

  it.each([
    { status: InvoiceStatus.PAID },
    { status: InvoiceStatus.CANCELLED },
    { status: InvoiceStatus.PENDING, sii_number: 42 },
  ])('does not delete protected invoices %j', async (fields) => {
    invoiceRepository.findOne.mockResolvedValue({ id, version: 1, ...fields });
    await expect(service.remove(id, 1, 'operator')).rejects.toThrow(
      BadRequestException,
    );
    expect(invoiceRepository.delete).not.toHaveBeenCalled();
  });

  it('only deletes a pending invoice without an SII number', async () => {
    invoiceRepository.findOne.mockResolvedValue({
      id,
      version: 1,
      status: InvoiceStatus.PENDING,
      sii_number: null,
    });
    invoiceRepository.delete.mockResolvedValue({ affected: 1 });
    await service.remove(id, 1, 'operator');
    expect(invoiceRepository.delete).toHaveBeenCalledWith({
      id,
      version: 1,
      status: InvoiceStatus.PENDING,
      sii_number: expect.objectContaining({ type: 'isNull' }),
    });
  });

  it('skips invalid numeric identifiers before querying postgres', async () => {
    await expect(service.findOne('1e2')).rejects.toThrow(NotFoundException);
    expect(invoiceRepository.findOne).not.toHaveBeenCalled();
  });

  it('uses the Santiago date when querying overdue invoices', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2025-07-01T03:59:59Z'));
    try {
      invoiceRepository.find.mockResolvedValue([{ due_date: '2025-06-29' }]);
      const result = await service.findOverdue();
      expect(result[0].days_overdue).toBe(1);
      expect(
        invoiceRepository.find.mock.calls[0][0].where.due_date.value,
      ).toEqual('2025-06-30');
    } finally {
      jest.useRealTimers();
    }
  });
});
