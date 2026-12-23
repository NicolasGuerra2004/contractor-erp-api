import { DocumentStorage } from '../files/document-storage';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import { ClientsService } from '../clients/clients.service';
import { Client } from '../clients/entities/client.entity';
import { Invoice } from '../invoices/entities/invoice.entity';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';
import { CreateProjectDto } from './dto/create-project.dto';
import { ProjectDetail } from './entities/project-details.entity';
import { ProjectClosureAdjustment } from './entities/project-closure-adjustment.entity';
import { Project } from './entities/project.entity';
import { PaymentModality } from './enums/projects-payments.enum';
import { ProjectStatus } from './enums/projects-status.enum';
import { ProjectsService } from './projects.service';

describe('ProjectsService', () => {
  let service: ProjectsService;
  const projects = {
    findOne: jest.fn(),
    create: jest.fn((data) => Object.assign(new Project(), data)),
    save: jest.fn(),
    existsBy: jest.fn(),
    update: jest.fn(),
  };
  const projectDetails = { create: jest.fn((data) => data) };
  const invoices = { existsBy: jest.fn() };
  const adjustments = {
    findOneBy: jest.fn(),
    create: jest.fn((data) => data),
    save: jest.fn(),
    update: jest.fn(),
  };
  const storage = { hasFile: jest.fn() };
  const clientsService = {
    findOneById: jest.fn(async (id: string) => ({ id }) as Client),
  };
  let invoiceRows: Partial<Invoice>[];
  let detailRows: Partial<ProjectDetail>[];
  const manager = {
    getRepository: jest.fn((entity: unknown) =>
      entity === Project
        ? projects
        : entity === ProjectDetail
          ? projectDetails
          : entity === ProjectClosureAdjustment
            ? adjustments
            : invoices,
    ),
    findBy: jest.fn((entity: unknown) =>
      Promise.resolve(entity === Invoice ? invoiceRows : detailRows),
    ),
  };

  beforeEach(async () => {
    invoiceRows = [];
    detailRows = [];
    projects.findOne.mockReset();
    projects.save.mockReset();
    projects.update.mockReset();
    projects.update.mockResolvedValue({ affected: 1 });
    projects.existsBy.mockReset();
    invoices.existsBy.mockReset();
    adjustments.findOneBy.mockReset();
    adjustments.findOneBy.mockResolvedValue(null);
    adjustments.save.mockReset();
    adjustments.update.mockReset();
    storage.hasFile.mockReset();
    storage.hasFile.mockResolvedValue(true);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: DocumentStorage, useValue: storage },
        { provide: getRepositoryToken(Project), useValue: projects },
        { provide: ClientsService, useValue: clientsService },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn((run) => run(manager)),
          },
        },
      ],
    }).compile();

    service = module.get(ProjectsService);
  });

  const detail = {
    item_number: 1,
    description: 'Work',
    quantity: 1.25,
    unit_price: 10,
    total: 13,
  };
  const project = {
    client_id: 'client',
    sheet: 1,
    title: 'Project',
    date: '2025-01-01',
    total_net: 13,
  };
  const readyToClose = () => {
    const currentProject = {
      ...project,
      version: 1,
      status: ProjectStatus.COMPLETED,
      total_cost: 1000,
      general_expenses: 0,
      utilities: 0,
      total_net: 1000,
      markup_bps: null,
      payment_modality: PaymentModality.SINGLE_PAYMENT,
      client: { id: 'client' },
      details: [],
      orders: [],
      closure_adjustments: [],
    };
    projects.findOne.mockImplementation(() => ({
      ...currentProject,
      invoices: invoiceRows,
    }));
  };
  const issuedPaidInvoice = (
    total_amount: number,
    pdf_path = '/api/v1/files/invoices/paid.pdf',
  ) => ({
    status: InvoiceStatus.PAID,
    sii_number: 1,
    total_amount,
    pdf_path,
  });

  it('accepts fractional quantities and rounds the line amount to whole pesos', async () => {
    const result = await service.create({ ...project, details: [detail] });
    expect(result.details).toEqual([{ ...detail, position: 0 }]);
  });

  it('validates automatic percentages and accepts an explicit zero', async () => {
    const data = { ...project, total_cost: 13, details: [detail] };
    await expect(service.create({ ...data, markup_bps: 2000 })).rejects.toThrow(
      BadRequestException,
    );
    expect((await service.create({ ...data, markup_bps: 0 })).total_net).toBe(
      13,
    );
    expect(
      (
        await service.create({
          ...data,
          markup_bps: 2000,
          general_expenses: 3,
          total_net: 16,
        })
      ).total_net,
    ).toBe(16);
  });

  it('rejects duplicate item numbers on creation and update', async () => {
    const details = [detail, detail];
    await expect(service.create({ ...project, details })).rejects.toThrow(
      BadRequestException,
    );
    projects.findOne.mockResolvedValue({ version: 1 });
    await expect(
      service.update('id', { details, expected_version: 1 }),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    { client_id: 'another' },
    { payment_modality: PaymentModality.INSTALLMENTS },
  ])('locks billing fields when invoices are active', async (change) => {
    projects.findOne.mockResolvedValue({
      ...project,
      version: 1,
      client: { id: 'client' },
      payment_modality: PaymentModality.SINGLE_PAYMENT,
    });
    invoices.existsBy.mockResolvedValue(true);
    await expect(
      service.update('id', { ...change, expected_version: 1 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects project details whose total differs from quantity times unit price', async () => {
    const dto: CreateProjectDto = {
      client_id: 'client-id',
      sheet: 1,
      title: 'Project',
      date: '2025-01-01',
      total_net: 10,
      details: [
        {
          item_number: 1,
          description: 'Work',
          quantity: 2,
          unit_price: 3,
          total: 5,
        },
      ],
    };

    await expect(service.create(dto)).rejects.toThrow(BadRequestException);
  });

  it('rejects project totals that do not match their breakdown', async () => {
    const dto: CreateProjectDto = {
      client_id: 'client-id',
      sheet: 1,
      title: 'Project',
      date: '2025-01-01',
      total_cost: 100,
      general_expenses: 20,
      utilities: 30,
      total_net: 149,
    };

    await expect(service.create(dto)).rejects.toThrow(BadRequestException);
  });

  it('does not reprice the budget during a paid closure', async () => {
    readyToClose();
    invoiceRows = [issuedPaidInvoice(952)];
    await expect(
      service.update('00000000-0000-4000-8000-000000000001', {
        expected_version: 1,
        work_completed_confirmation: true,
        status: ProjectStatus.PAID,
        total_net: 800,
      }),
    ).rejects.toMatchObject({ response: { code: 'CLOSURE_BUDGET_CHANGE' } });
    expect(projects.update).not.toHaveBeenCalled();
    expect(adjustments.save).not.toHaveBeenCalled();
  });

  it('closes exact billing without creating an adjustment', async () => {
    readyToClose();
    invoiceRows = [issuedPaidInvoice(1190)];

    await service.update('00000000-0000-4000-8000-000000000001', {
      status: ProjectStatus.PAID,
      expected_version: 1,
      work_completed_confirmation: true,
    });

    expect(adjustments.save).not.toHaveBeenCalled();
    expect(projects.update).toHaveBeenCalledWith(
      { id: '00000000-0000-4000-8000-000000000001', version: 1 },
      expect.objectContaining({ status: ProjectStatus.PAID, version: 2 }),
    );
  });

  it.each([undefined, 499])(
    'rejects an adjustment closure without exact confirmation (%s)',
    async (amount) => {
      readyToClose();
      invoiceRows = [issuedPaidInvoice(690)];

      await expect(
        service.update('00000000-0000-4000-8000-000000000001', {
          status: ProjectStatus.PAID,
          expected_version: 1,
          work_completed_confirmation: true,
          ...(amount === undefined
            ? {}
            : {
                adjustment_confirmation: {
                  amount,
                  reason: 'Acordado con el cliente',
                },
              }),
        }),
      ).rejects.toThrow(BadRequestException);
      expect(adjustments.save).not.toHaveBeenCalled();
    },
  );

  it.each([
    [690, 500],
    [1690, -500],
  ])(
    'persists the accepted signed difference %i / %i',
    async (total, difference) => {
      readyToClose();
      invoiceRows = [issuedPaidInvoice(total)];

      await service.update('00000000-0000-4000-8000-000000000001', {
        status: ProjectStatus.PAID,
        expected_version: 1,
        work_completed_confirmation: true,
        adjustment_confirmation: {
          amount: difference,
          reason: 'Acordado con el cliente',
        },
      });

      expect(adjustments.save).toHaveBeenCalledWith(
        expect.objectContaining({
          difference,
          reason: 'Acordado con el cliente',
          active: true,
        }),
      );
    },
  );

  it.each([
    [InvoiceStatus.PENDING, 690, '/api/v1/files/invoices/paid.pdf'],
    [InvoiceStatus.PAID, 690, ''],
  ])(
    'rejects closure with unpaid invoices or missing PDF',
    async (status, total, pdf) => {
      readyToClose();
      invoiceRows = [{ ...issuedPaidInvoice(total, pdf), status }];

      await expect(
        service.update('00000000-0000-4000-8000-000000000001', {
          status: ProjectStatus.PAID,
          expected_version: 1,
          work_completed_confirmation: true,
          adjustment_confirmation: {
            amount: 500,
            reason: 'Acordado con el cliente',
          },
        }),
      ).rejects.toThrow(BadRequestException);
      expect(projects.update).not.toHaveBeenCalled();
    },
  );

  it('requires the work-completed confirmation and an available physical PDF', async () => {
    readyToClose();
    invoiceRows = [issuedPaidInvoice(690)];
    await expect(
      service.update('00000000-0000-4000-8000-000000000001', {
        status: ProjectStatus.PAID,
        expected_version: 1,
        adjustment_confirmation: {
          amount: 500,
          reason: 'Acordado con el cliente',
        },
      }),
    ).rejects.toThrow(BadRequestException);

    storage.hasFile.mockResolvedValue(false);
    await expect(
      service.update('00000000-0000-4000-8000-000000000001', {
        status: ProjectStatus.PAID,
        expected_version: 1,
        work_completed_confirmation: true,
        adjustment_confirmation: {
          amount: 500,
          reason: 'Acordado con el cliente',
        },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a stale version and reopens by invalidating the active adjustment', async () => {
    projects.findOne.mockResolvedValue({
      ...project,
      version: 2,
      status: ProjectStatus.COMPLETED,
      client: { id: 'client' },
    });
    await expect(
      service.update('00000000-0000-4000-8000-000000000001', {
        status: ProjectStatus.PAID,
        expected_version: 1,
        work_completed_confirmation: true,
      }),
    ).rejects.toThrow(ConflictException);

    projects.findOne.mockResolvedValue({
      ...project,
      version: 1,
      status: ProjectStatus.PAID,
      client: { id: 'client' },
      details: [],
      orders: [],
      invoices: [],
      closure_adjustments: [],
    });
    adjustments.findOneBy.mockResolvedValue({
      id: 'adjustment-id',
      active: true,
    });
    await service.update('00000000-0000-4000-8000-000000000001', {
      status: ProjectStatus.COMPLETED,
      expected_version: 1,
    });

    expect(adjustments.update).toHaveBeenCalledWith(
      { id: 'adjustment-id' },
      { active: false },
    );
  });

  it('rejects a concurrent versioned write', async () => {
    readyToClose();
    invoiceRows = [issuedPaidInvoice(1190)];
    projects.update.mockResolvedValue({ affected: 0 });

    await expect(
      service.update('00000000-0000-4000-8000-000000000001', {
        status: ProjectStatus.PAID,
        expected_version: 1,
        work_completed_confirmation: true,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('prevents a closed budget edit from changing its accepted difference', async () => {
    projects.findOne.mockResolvedValue({
      ...project,
      version: 1,
      status: ProjectStatus.PAID,
      total_cost: 1000,
      general_expenses: 0,
      utilities: 0,
      total_net: 1000,
      markup_bps: null,
      payment_modality: PaymentModality.SINGLE_PAYMENT,
      client: { id: 'client' },
    });
    detailRows = [
      {
        item_number: 1,
        quantity: 1,
        unit_price: 1000,
        total: 1000,
      },
    ];
    invoiceRows = [issuedPaidInvoice(690)];
    adjustments.findOneBy.mockResolvedValue({
      id: 'adjustment-id',
      difference: 500,
    });

    await expect(
      service.update('00000000-0000-4000-8000-000000000001', {
        total_net: 1100,
        utilities: 100,
        expected_version: 1,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(projects.update).not.toHaveBeenCalled();
  });

  it('creates a related additional folio without copying the original budget', async () => {
    projects.findOne.mockResolvedValue({
      id: 'original-id',
      sheet: 1,
      additional_number: 0,
      client: { id: 'client' },
    });

    const additional = await service.create({
      ...project,
      total_cost: 0,
      total_net: 0,
      sheet: 1,
      additional_number: 1,
      parent_project_id: 'original-id',
      details: [
        {
          item_number: 1,
          description: 'Additional work',
          quantity: 1,
          unit_price: 0,
          total: 0,
        },
      ],
    });

    expect(additional).toMatchObject({
      additional_number: 1,
      commercial_sheet: '1-1',
      total_net: 0,
      parent_project: { id: 'original-id' },
    });
    expect(additional.details).toHaveLength(1);
    expect(additional.details?.[0]).toMatchObject({
      description: 'Additional work',
      total: 0,
    });
  });

  it('rejects an additional with a different client or base folio', async () => {
    projects.findOne.mockResolvedValue({
      id: 'original-id',
      sheet: 2,
      additional_number: 0,
      client: { id: 'another-client' },
    });

    await expect(
      service.create({
        ...project,
        total_cost: 0,
        total_net: 0,
        additional_number: 1,
        parent_project_id: 'original-id',
        details: [
          {
            item_number: 1,
            description: 'Additional work',
            quantity: 1,
            unit_price: 0,
            total: 0,
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('reports a duplicate commercial folio as a conflict', async () => {
    projects.save.mockRejectedValue(
      new QueryFailedError(
        'INSERT INTO projects',
        [],
        Object.assign(new Error('Duplicate folio'), { code: '23505' }),
      ),
    );

    await expect(
      service.create({ ...project, details: [detail] }),
    ).rejects.toThrow(ConflictException);
  });

  it('does not allow deleting an original with related additional folios', async () => {
    projects.findOne.mockResolvedValue({
      ...project,
      id: 'original-id',
      version: 1,
      commercial_sheet: '1',
      client: { id: 'client' },
    });
    projects.existsBy.mockResolvedValue(true);

    await expect(service.remove('original-id', 1, 'operator')).rejects.toThrow(
      BadRequestException,
    );
  });
});
