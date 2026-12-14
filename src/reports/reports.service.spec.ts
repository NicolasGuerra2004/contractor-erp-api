import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ClientsService } from '../clients/clients.service';
import { Invoice } from '../invoices/entities/invoice.entity';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';
import { PurchaseDocument } from '../materials/entities/purchase-document.entity';
import { PurchaseDocumentType } from '../materials/enums/purchase-document-type.enum';
import { Project } from '../projects/entities/project.entity';
import { ProjectsService } from '../projects/projects.service';
import { ReportsService } from './reports.service';

describe('ReportsService', () => {
  let service: ReportsService;
  let invoiceRepository: {
    createQueryBuilder: jest.Mock;
    find: jest.Mock;
  };
  let purchaseDocumentRepository: {
    createQueryBuilder: jest.Mock;
  };

  beforeEach(async () => {
    invoiceRepository = {
      createQueryBuilder: jest.fn(),
      find: jest.fn(),
    };
    purchaseDocumentRepository = {
      createQueryBuilder: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReportsService,
        { provide: ProjectsService, useValue: {} },
        { provide: ClientsService, useValue: {} },
        { provide: getRepositoryToken(Project), useValue: {} },
        {
          provide: getRepositoryToken(PurchaseDocument),
          useValue: purchaseDocumentRepository,
        },
        { provide: getRepositoryToken(Invoice), useValue: invoiceRepository },
      ],
    }).compile();

    service = module.get(ReportsService);
  });

  it('subtracts period credit notes and only counts invoice documents for IVA credit', async () => {
    const createQueryBuilder = (documents: unknown[]) => {
      const builder = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(documents),
      };
      return builder;
    };
    const issuedInvoices = createQueryBuilder([
      { net_amount: 100, iva_amount: 19, total_amount: 119 },
    ]);
    const creditNotes = createQueryBuilder([
      { net_amount: 20, iva_amount: 4, total_amount: 24 },
    ]);
    const purchaseDocuments = createQueryBuilder([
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

    invoiceRepository.createQueryBuilder
      .mockReturnValueOnce(issuedInvoices)
      .mockReturnValueOnce(creditNotes);
    purchaseDocumentRepository.createQueryBuilder.mockReturnValue(
      purchaseDocuments,
    );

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
    jest.useFakeTimers().setSystemTime(new Date('2025-03-15T12:00:00.000Z'));
    invoiceRepository.find.mockResolvedValue([
      {
        id: 'overdue',
        status: InvoiceStatus.PENDING,
        due_date: '2025-03-10',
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
        total_amount: 300,
        project: {
          id: 'project-3',
          sheet: 3,
          title: 'Upcoming project',
          client: { id: 'client-3', rut: '3-5', name: 'Client', email: null },
        },
      },
    ]);

    try {
      const summary = await service.getCollectionsSummary();

      expect(summary.summary).toEqual({
        pending_count: 3,
        overdue_count: 1,
        total_receivable: 600,
        total_overdue: 100,
      });
      expect(summary.items.map((item) => item.days_overdue)).toEqual([5, 0, 0]);
    } finally {
      jest.useRealTimers();
    }
  });
});
