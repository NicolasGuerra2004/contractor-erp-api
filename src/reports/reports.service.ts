import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ClientsService } from '../clients/clients.service';
import { Invoice } from '../invoices/entities/invoice.entity';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';
import { PurchaseDocument } from '../materials/entities/purchase-document.entity';
import { PurchaseDocumentType } from '../materials/enums/purchase-document-type.enum';
import { Project } from '../projects/entities/project.entity';
import { ProjectsService } from '../projects/projects.service';

@Injectable()
export class ReportsService {
  constructor(
    private readonly projectsService: ProjectsService,
    private readonly clientsService: ClientsService,
    @InjectRepository(Project)
    private readonly projectRepository: Repository<Project>,
    @InjectRepository(PurchaseDocument)
    private readonly purchaseDocumentRepository: Repository<PurchaseDocument>,
    @InjectRepository(Invoice)
    private readonly invoiceRepository: Repository<Invoice>,
  ) {}

  async getProjectFinancialSummary(term: string) {
    const project = await this.projectsService.findOne(term);

    const materials = project.materials ?? [];
    const actualMaterialsNet = materials.reduce(
      (acc, item) => acc + item.net_amount,
      0,
    );

    const activeInvoices = (project.invoices ?? []).filter(
      (inv) => inv.status !== InvoiceStatus.CANCELLED,
    );
    const invoicedNet = activeInvoices.reduce(
      (acc, inv) => acc + inv.net_amount,
      0,
    );
    const invoicedTotal = activeInvoices.reduce(
      (acc, inv) => acc + inv.total_amount,
      0,
    );
    const paidTotal = activeInvoices
      .filter((inv) => inv.status === InvoiceStatus.PAID)
      .reduce((acc, inv) => acc + inv.total_amount, 0);

    return {
      project: {
        id: project.id,
        sheet: project.sheet,
        title: project.title,
        status: project.status,
        client: {
          id: project.client.id,
          rut: project.client.rut,
          name: project.client.name,
        },
      },
      costs: {
        budgeted_cost: project.total_cost,
        general_expenses: project.general_expenses,
        actual_materials_net: actualMaterialsNet,
        cost_variance: project.total_cost - actualMaterialsNet,
      },
      profitability: {
        quoted_net: project.total_net,
        expected_utilities: project.utilities,
        margin_after_materials:
          project.total_net - actualMaterialsNet - project.general_expenses,
      },
      billing: {
        invoiced_net: invoicedNet,
        invoiced_total: invoicedTotal,
        paid_total: paidTotal,
        pending_collection: invoicedTotal - paidTotal,
        pending_to_invoice_net: Math.max(0, project.total_net - invoicedNet),
      },
    };
  }

  async getClientSummary(term: string) {
    const client = await this.clientsService.findOne(term);

    const projects = await this.projectRepository.find({
      where: { client: { id: client.id } },
      relations: { invoices: true },
      order: { date: 'DESC' },
    });

    let totalQuotedNet = 0;
    let totalInvoiced = 0;
    let totalPaid = 0;

    const projectBreakdown = projects.map((project) => {
      const activeInvoices = (project.invoices ?? []).filter(
        (inv) => inv.status !== InvoiceStatus.CANCELLED,
      );
      const invoiced = activeInvoices.reduce(
        (acc, inv) => acc + inv.total_amount,
        0,
      );
      const paid = activeInvoices
        .filter((inv) => inv.status === InvoiceStatus.PAID)
        .reduce((acc, inv) => acc + inv.total_amount, 0);

      totalQuotedNet += project.total_net;
      totalInvoiced += invoiced;
      totalPaid += paid;

      return {
        id: project.id,
        sheet: project.sheet,
        title: project.title,
        status: project.status,
        total_net: project.total_net,
        invoiced_total: invoiced,
        paid_total: paid,
        pending_debt: invoiced - paid,
      };
    });

    return {
      client: {
        id: client.id,
        rut: client.rut,
        name: client.name,
        email: client.email,
        phone: client.phone,
      },
      summary: {
        total_projects: projects.length,
        total_quoted_net: totalQuotedNet,
        total_invoiced: totalInvoiced,
        total_paid: totalPaid,
        total_pending_debt: totalInvoiced - totalPaid,
      },
      projects: projectBreakdown,
    };
  }

  async getMonthlyTaxSummary(period: string) {
    const invoices = await this.invoiceRepository
      .createQueryBuilder('invoice')
      .where("TO_CHAR(invoice.issue_date, 'YYYY-MM') = :period", { period })
      .andWhere('invoice.status != :cancelled', {
        cancelled: InvoiceStatus.CANCELLED,
      })
      .getMany();

    const purchaseDocuments = await this.purchaseDocumentRepository
      .createQueryBuilder('doc')
      .where("TO_CHAR(doc.purchase_date, 'YYYY-MM') = :period", { period })
      .getMany();

    const creditDocuments = purchaseDocuments.filter(
      (doc) => doc.document_type === PurchaseDocumentType.INVOICE,
    );

    const netSales = invoices.reduce((acc, inv) => acc + inv.net_amount, 0);
    const ivaDebit = invoices.reduce((acc, inv) => acc + inv.iva_amount, 0);
    const totalSales = invoices.reduce((acc, inv) => acc + inv.total_amount, 0);

    const netPurchases = purchaseDocuments.reduce(
      (acc, doc) => acc + doc.net_amount,
      0,
    );
    const ivaCredit = creditDocuments.reduce(
      (acc, doc) => acc + doc.iva_amount,
      0,
    );
    const totalPurchases = purchaseDocuments.reduce(
      (acc, doc) => acc + doc.total_amount,
      0,
    );

    const ivaBalance = ivaDebit - ivaCredit;

    return {
      period,
      disclaimer:
        'Estimación administrativa basada en documentos registrados; validar saldos remanentes con contador.',
      sales: {
        invoices_count: invoices.length,
        net_amount: netSales,
        iva_debit: ivaDebit,
        total_amount: totalSales,
      },
      purchases: {
        documents_count: purchaseDocuments.length,
        credit_invoices_count: creditDocuments.length,
        net_amount: netPurchases,
        iva_credit: ivaCredit,
        total_amount: totalPurchases,
      },
      tax_balance: {
        estimated_iva_to_pay: ivaBalance > 0 ? ivaBalance : 0,
        estimated_iva_remaining_credit:
          ivaBalance < 0 ? Math.abs(ivaBalance) : 0,
      },
    };
  }
}