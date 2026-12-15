import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, IsNull, Not, Repository } from 'typeorm';
import { ClientsService } from '../clients/clients.service';
import {
  calculateDaysOverdue,
  getChileTodayString,
  toDateOnlyString,
} from '../common/utils/date.util';
import { Debt } from '../debts/entities/debt.entity';
import { Invoice } from '../invoices/entities/invoice.entity';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';
import { PurchaseDocument } from '../materials/entities/purchase-document.entity';
import { PurchaseDocumentType } from '../materials/enums/purchase-document-type.enum';
import { Project } from '../projects/entities/project.entity';
import { ProjectStatus } from '../projects/enums/projects-status.enum';
import { ProjectsService } from '../projects/projects.service';

const amountFields = { net_amount: true, iva_amount: true, total_amount: true };

type Amounts = Pick<Invoice, keyof typeof amountFields>;

function sumAmounts(documents: Amounts[]) {
  return documents.reduce(
    (totals, doc) => ({
      net: totals.net + doc.net_amount,
      iva: totals.iva + doc.iva_amount,
      total: totals.total + doc.total_amount,
    }),
    { net: 0, iva: 0, total: 0 },
  );
}

function monthRange(period: string) {
  const first = new Date(`${period}-01`);
  const last = new Date(first);
  last.setUTCMonth(first.getUTCMonth() + 1, 0);
  return Between(toDateOnlyString(first), toDateOnlyString(last));
}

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
    @InjectRepository(Debt)
    private readonly debtRepository: Repository<Debt>,
  ) {}

  async getProjectFinancialSummary(term: string) {
    const project = await this.projectsService.findOne(term);

    const materials = project.materials ?? [];
    const actualMaterialsNet = materials.reduce(
      (acc, item) => acc + item.net_amount,
      0,
    );

    const activeInvoices = (project.invoices ?? []).filter(
      (inv) => inv.sii_number != null && inv.status !== InvoiceStatus.CANCELLED,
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
        version: project.version,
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
        over_budget_net: Math.max(0, invoicedNet - project.total_net),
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
        (inv) =>
          inv.sii_number != null && inv.status !== InvoiceStatus.CANCELLED,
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
        version: project.version,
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

  async getCollectionsSummary() {
    const today = getChileTodayString();
    const pendingInvoices = await this.invoiceRepository.find({
      where: { status: InvoiceStatus.PENDING, sii_number: Not(IsNull()) },
      relations: {
        project: {
          client: true,
        },
      },
      order: { due_date: 'ASC' },
    });

    const items = pendingInvoices.map((invoice) => {
      const daysOverdue = calculateDaysOverdue(invoice.due_date, today);
      return {
        invoice_id: invoice.id,
        version: invoice.version,
        sii_number: invoice.sii_number,
        purchase_order_number: invoice.purchase_order_number,
        installment_number: invoice.installment_number,
        issue_date: invoice.issue_date,
        due_date: invoice.due_date,
        is_overdue: daysOverdue > 0,
        days_overdue: daysOverdue,
        net_amount: invoice.net_amount,
        iva_amount: invoice.iva_amount,
        total_amount: invoice.total_amount,
        project: {
          id: invoice.project.id,
          version: invoice.project.version,
          sheet: invoice.project.sheet,
          title: invoice.project.title,
        },
        client: {
          id: invoice.project.client.id,
          rut: invoice.project.client.rut,
          name: invoice.project.client.name,
          email: invoice.project.client.email,
        },
      };
    });

    return { summary: this.summarizeCollections(items), items };
  }

  private summarizeCollections(items: (Amounts & { is_overdue: boolean })[]) {
    const overdue = items.filter((item) => item.is_overdue);
    const receivableAmounts = sumAmounts(items);
    const overdueAmounts = sumAmounts(overdue);
    return {
      pending_count: items.length,
      overdue_count: overdue.length,
      total_receivable: receivableAmounts.total,
      total_receivable_net: receivableAmounts.net,
      total_receivable_iva: receivableAmounts.iva,
      total_overdue: overdueAmounts.total,
      total_overdue_net: overdueAmounts.net,
      total_overdue_iva: overdueAmounts.iva,
    };
  }

  async getMonthlyDashboard(period: string) {
    const today = getChileTodayString();
    const [projectCounts, { issued, tax }, payments, debts, pending] =
      await Promise.all([
        this.projectRepository
          .createQueryBuilder('project')
          .select('project.status', 'status')
          .addSelect('COUNT(*)', 'count')
          .groupBy('project.status')
          .getRawMany<{ status: ProjectStatus; count: string }>(),
        this.getMonthlyFigures(period),
        this.invoiceRepository.find({
          select: amountFields,
          where: {
            status: InvoiceStatus.PAID,
            sii_number: Not(IsNull()),
            paid_at: monthRange(period),
          },
        }),
        this.debtRepository.find({
          select: { amount: true, is_paid: true },
          where: { period },
        }),
        this.invoiceRepository.find({
          select: { ...amountFields, due_date: true },
          where: { status: InvoiceStatus.PENDING, sii_number: Not(IsNull()) },
        }),
      ]);

    const projects = {
      [ProjectStatus.PENDING]: 0,
      [ProjectStatus.COMPLETED]: 0,
      [ProjectStatus.CANCELLED]: 0,
    };
    for (const row of projectCounts) projects[row.status] = Number(row.count);

    const paid = sumAmounts(payments);
    const expenses = {
      paid_count: 0,
      paid_amount: 0,
      pending_count: 0,
      pending_amount: 0,
    };
    for (const debt of debts) {
      if (debt.is_paid) {
        expenses.paid_count++;
        expenses.paid_amount += debt.amount;
      } else {
        expenses.pending_count++;
        expenses.pending_amount += debt.amount;
      }
    }

    return {
      period,
      projects,
      billing: {
        issued_net: issued.net,
        issued_total: issued.total,
        paid_net: paid.net,
        paid_total: paid.total,
      },
      purchases: tax.purchases,
      debts: expenses,
      collections: this.summarizeCollections(
        pending.map(({ due_date, ...amounts }) => ({
          ...amounts,
          is_overdue: calculateDaysOverdue(due_date, today) > 0,
        })),
      ),
      tax_balance: tax.tax_balance,
    };
  }

  async getMonthlyTaxSummary(period: string) {
    const { tax } = await this.getMonthlyFigures(period);
    return tax;
  }

  private async getMonthlyFigures(period: string) {
    const [issuedInvoices, creditNotes, purchaseDocuments] = await Promise.all([
      this.invoiceRepository.find({
        select: { ...amountFields, status: true },
        where: { issue_date: monthRange(period), sii_number: Not(IsNull()) },
      }),
      this.invoiceRepository.find({
        select: amountFields,
        where: {
          status: InvoiceStatus.CANCELLED,
          credit_note_date: monthRange(period),
          sii_number: Not(IsNull()),
        },
      }),
      this.purchaseDocumentRepository.find({
        select: { ...amountFields, document_type: true },
        where: { purchase_date: monthRange(period) },
      }),
    ]);
    const creditDocuments = purchaseDocuments.filter(
      (doc) => doc.document_type === PurchaseDocumentType.INVOICE,
    );
    const sales = sumAmounts(issuedInvoices);
    const notes = sumAmounts(creditNotes);
    const purchases = sumAmounts(purchaseDocuments);
    const ivaDebit = sales.iva - notes.iva;
    const ivaCredit = sumAmounts(creditDocuments).iva;
    const ivaBalance = ivaDebit - ivaCredit;

    const tax = {
      period,
      disclaimer:
        'Estimación administrativa basada en documentos registrados; validar saldos remanentes con contador.',
      sales: {
        invoices_count: issuedInvoices.length,
        credit_notes_count: creditNotes.length,
        net_amount: sales.net - notes.net,
        iva_debit: ivaDebit,
        total_amount: sales.total - notes.total,
      },
      purchases: {
        documents_count: purchaseDocuments.length,
        credit_invoices_count: creditDocuments.length,
        net_amount: purchases.net,
        iva_credit: ivaCredit,
        total_amount: purchases.total,
      },
      tax_balance: {
        estimated_iva_to_pay: Math.max(0, ivaBalance),
        estimated_iva_remaining_credit: Math.max(0, -ivaBalance),
      },
    };
    const issued = sumAmounts(
      issuedInvoices.filter(
        (invoice) => invoice.status !== InvoiceStatus.CANCELLED,
      ),
    );
    return { issued, tax };
  }
}
