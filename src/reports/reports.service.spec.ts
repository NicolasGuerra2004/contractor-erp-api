import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ClientsService } from '../clients/clients.service';
import { Debt } from '../debts/entities/debt.entity';
import { Invoice } from '../invoices/entities/invoice.entity';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';
import { PurchaseDocument } from '../materials/entities/purchase-document.entity';
import { PurchaseDocumentType } from '../materials/enums/purchase-document-type.enum';
import { Project } from '../projects/entities/project.entity';
import { ProjectsService } from '../projects/projects.service';
import { ReportsService } from './reports.service';

describe('ReportsService', () => {
  let service: ReportsService;
  const invoiceRepository = { find: jest.fn() };
  const purchaseDocumentRepository = { find: jest.fn() };
  const debtRepository = { find: jest.fn() };
  const projectRepository = { query: jest.fn() };
  const projectsService = { findOne: jest.fn() };

  afterEach(() => {
    jest.useRealTimers();
    jest.resetAllMocks();
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReportsService,
        { provide: ProjectsService, useValue: projectsService },
        { provide: ClientsService, useValue: {} },
        { provide: getRepositoryToken(Project), useValue: projectRepository },
        { provide: getRepositoryToken(Debt), useValue: debtRepository },
        {
          provide: getRepositoryToken(PurchaseDocument),
          useValue: purchaseDocumentRepository,
        },
        { provide: getRepositoryToken(Invoice), useValue: invoiceRepository },
      ],
    }).compile();

    service = module.get(ReportsService);
  });

  it('deducts actual materials only once from quoted revenue', async () => {
    projectsService.findOne.mockResolvedValue({
      client: {},
      total_net: 120,
      total_cost: 100,
      general_expenses: 15,
      utilities: 5,
      materials: [{ net_amount: 40 }],
    });
    const summary = await service.getProjectFinancialSummary('1');
    expect(summary.profitability.margin_after_materials).toBe(80);
  });

  it('subtracts period credit notes and only counts invoice documents for IVA credit', async () => {
    invoiceRepository.find.mockResolvedValueOnce([
      { net_amount: 100, iva_amount: 19, total_amount: 119 },
    ]);
    invoiceRepository.find.mockResolvedValueOnce([
      { net_amount: 20, iva_amount: 4, total_amount: 24 },
    ]);
    purchaseDocumentRepository.find.mockResolvedValue([
      {
        document_type: PurchaseDocumentType.INVOICE,
        net_amount: 100,
        iva_amount: 19,
        total_amount: 119,
      },
      {
        document_type: PurchaseDocumentType.RECEIPT,
        net_amount: 50,
        iva_amount: 10,
        total_amount: 60,
      },
    ]);

    const summary = await service.getMonthlyTaxSummary('2025-01');

    expect(summary.sales).toMatchObject({
      net_amount: 80,
      iva_debit: 15,
      total_amount: 95,
    });
    expect(summary.purchases).toMatchObject({
      documents_count: 2,
      credit_invoices_count: 1,
      net_amount: 150,
      iva_credit: 19,
      total_amount: 179,
    });
  });

  it('calculates overdue days and receivable totals', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2025-03-16T02:59:59.000Z'));
    invoiceRepository.find.mockResolvedValue([
      {
        id: 'overdue',
        status: InvoiceStatus.PENDING,
        due_date: new Date('2025-03-10'),
        net_amount: 84,
        iva_amount: 16,
        total_amount: 100,
        project: {
          id: 'project-1',
          sheet: 1,
          title: 'Overdue project',
          client: { id: 'client-1', rut: '1-9', name: 'Client', email: null },
        },
      },
      {
        id: 'due-today',
        status: InvoiceStatus.PENDING,
        due_date: '2025-03-15',
        net_amount: 168,
        iva_amount: 32,
        total_amount: 200,
        project: {
          id: 'project-2',
          sheet: 2,
          title: 'Current project',
          client: { id: 'client-2', rut: '2-7', name: 'Client', email: null },
        },
      },
      {
        id: 'upcoming',
        status: InvoiceStatus.PENDING,
        due_date: '2025-03-20',
        net_amount: 252,
        iva_amount: 48,
        total_amount: 300,
        project: {
          id: 'project-3',
          sheet: 3,
          title: 'Upcoming project',
          client: { id: 'client-3', rut: '3-5', name: 'Client', email: null },
        },
      },
    ]);

    const summary = await service.getCollectionsSummary();

    expect(summary.summary).toEqual({
      pending_count: 3,
      overdue_count: 1,
      total_receivable: 600,
      total_receivable_net: 504,
      total_receivable_iva: 96,
      total_overdue: 100,
      total_overdue_net: 84,
      total_overdue_iva: 16,
    });
    expect(summary.items.map((item) => item.days_overdue)).toEqual([5, 0, 0]);
  });

  it('shows the excess above budget without a negative amount left to invoice', async () => {
    projectsService.findOne.mockResolvedValue({
      total_net: 100,
      total_cost: 70,
      general_expenses: 20,
      client: {},
      invoices: [
        {
          sii_number: 1,
          status: InvoiceStatus.PENDING,
          net_amount: 120,
          total_amount: 143,
        },
        {
          sii_number: 2,
          status: InvoiceStatus.CANCELLED,
          net_amount: 60,
          total_amount: 71,
        },
      ],
    });
    const result = await service.getProjectFinancialSummary('1');
    expect(result.billing).toMatchObject({
      pending_to_invoice_net: 0,
      over_budget_net: 20,
    });
  });

  it('combines monthly billing, payments, purchases, expenses and current collections', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2025-03-01T02:30:00Z'));
    projectRepository.query.mockResolvedValue([
      {
        status: 'PENDING',
        count: 2,
        net: 300,
        registered_count: 1,
        registered_net: 200,
      },
      {
        status: 'COMPLETED',
        count: 1,
        registered_count: 1,
        registered_net: 100,
        unbilled_count: 1,
        remaining_count: 1,
        remaining_total: 119,
      },
    ]);
    const invoice = { net_amount: 200, iva_amount: 38, total_amount: 238 };
    const cancelled = {
      net_amount: 50,
      iva_amount: 10,
      total_amount: 60,
      status: InvoiceStatus.CANCELLED,
    };
    invoiceRepository.find
      .mockResolvedValueOnce([
        { ...invoice, status: InvoiceStatus.PENDING },
        cancelled,
      ])
      .mockResolvedValueOnce([cancelled])
      .mockResolvedValueOnce([
        { net_amount: 100, iva_amount: 19, total_amount: 119 },
      ])
      .mockResolvedValueOnce([{ ...invoice, due_date: '2025-02-27' }]);
    purchaseDocumentRepository.find.mockResolvedValue([
      {
        document_type: PurchaseDocumentType.INVOICE,
        net_amount: 100,
        iva_amount: 19,
        total_amount: 119,
      },
    ]);
    debtRepository.find.mockResolvedValue([
      { period: '2025-02', is_paid: true, amount: 75 },
      { period: '2025-02', is_paid: false, amount: 42, due_date: '2025-02-28' },
      { period: '2025-01', is_paid: false, amount: 12, due_date: '2025-01-28' },
    ]);

    const dashboard = await service.getMonthlyDashboard('2025-02');
    expect(dashboard).toMatchObject({
      period: '2025-02',
      projects: { PENDING: 2, COMPLETED: 1, CANCELLED: 0, PAID: 0 },
      budgets: {
        registered_count: 2,
        registered_net: 300,
        pending_net: 300,
        unbilled_count: 1,
        remaining_count: 1,
        remaining_total: 119,
      },
      outstanding: { count: 2, amount: 54, today_count: 1, overdue_count: 1 },
      billing: {
        issued_net: 200,
        issued_total: 238,
        paid_net: 100,
        paid_total: 119,
      },
      debts: {
        paid_count: 1,
        paid_amount: 75,
        pending_count: 1,
        pending_amount: 42,
      },
      purchases: {
        documents_count: 1,
        net_amount: 100,
        total_amount: 119,
        iva_credit: 19,
      },
      collections: {
        overdue_count: 1,
        total_overdue: 238,
        total_overdue_net: 200,
        total_overdue_iva: 38,
      },
      tax_balance: {
        estimated_iva_to_pay: 19,
        estimated_iva_remaining_credit: 0,
      },
    });
    expect(debtRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: [{ period: '2025-02' }, { is_paid: false }],
      }),
    );
    expect(invoiceRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: InvoiceStatus.PAID,
          sii_number: expect.anything(),
          paid_at: expect.objectContaining({
            value: ['2025-02-01', '2025-02-28'],
          }),
        },
      }),
    );
  });
});
