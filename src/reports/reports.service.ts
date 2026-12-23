import { notifications } from './notifications';
import { commercialPrice } from '../projects/commercial';
import { AlertPreferenceDto } from './dto/alert-preference.dto';
import { NotFoundException, Injectable } from '@nestjs/common';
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
import { isIssued } from '../projects/billing';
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

function invoiceTotals(invoices: Invoice[]) {
  let invoicedNet = 0;
  let invoicedTotal = 0;
  let paidTotal = 0;
  for (const invoice of invoices) {
    if (!isIssued(invoice)) continue;
    invoicedNet += invoice.net_amount;
    invoicedTotal += invoice.total_amount;
    if (invoice.status === InvoiceStatus.PAID)
      paidTotal += invoice.total_amount;
  }
  return { invoicedNet, invoicedTotal, paidTotal };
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

    const { invoicedNet, invoicedTotal, paidTotal } = invoiceTotals(
      project.invoices ?? [],
    );
    const acceptedAdjustment = project.active_closure_adjustment;
    const commercial = commercialPrice(project);
    // Estimate net for planning only. VAT and receivables always come from invoices.
    const effectiveNet =
      project.agreed_total == null
        ? project.total_net
        : Math.round((commercial.final_total * 100) / 119);
    const pendingTotal = acceptedAdjustment
      ? 0
      : Math.max(0, commercial.final_total - invoicedTotal);
    const pendingToInvoiceNet = acceptedAdjustment
      ? 0
      : project.agreed_total == null
        ? Math.max(0, project.total_net - invoicedNet)
        : Math.round((pendingTotal * 100) / 119);

    return {
      project: {
        id: project.id,
        version: project.version,
        sheet: project.sheet,
        commercial_sheet: project.commercial_sheet,
        additional_number: project.additional_number,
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
        effective_net: effectiveNet,
        expected_utilities:
          project.utilities - (project.total_net - effectiveNet),
        margin_after_materials: effectiveNet - actualMaterialsNet,
      },
      billing: {
        invoiced_net: invoicedNet,
        invoiced_total: invoicedTotal,
        paid_total: paidTotal,
        pending_collection: invoicedTotal - paidTotal,
        commercial,
        pending_to_invoice_total: pendingTotal,
        pending_to_invoice_net: pendingToInvoiceNet,
        over_budget_net:
          project.agreed_total == null
            ? Math.max(0, invoicedNet - project.total_net)
            : Math.max(
                0,
                Math.round(
                  ((invoicedTotal - commercial.final_total) * 100) / 119,
                ),
              ),
        accepted_adjustment: acceptedAdjustment,
        administrative_balance: acceptedAdjustment ? 0 : pendingToInvoiceNet,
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
    let totalAgreed = 0;
    let totalDiscount = 0;
    let totalInvoiced = 0;
    let totalPaid = 0;

    const projectBreakdown = projects.map((project) => {
      const { invoicedTotal: invoiced, paidTotal: paid } = invoiceTotals(
        project.invoices ?? [],
      );

      totalQuotedNet += project.total_net;
      const commercial = commercialPrice(project);
      totalAgreed += commercial.final_total;
      totalDiscount += commercial.discount;
      totalInvoiced += invoiced;
      totalPaid += paid;

      return {
        id: project.id,
        version: project.version,
        sheet: project.sheet,
        commercial_sheet: project.commercial_sheet,
        additional_number: project.additional_number,
        title: project.title,
        status: project.status,
        total_net: project.total_net,
        commercial,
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
        total_agreed: totalAgreed,
        total_commercial_discount: totalDiscount,
        total_invoiced: totalInvoiced,
        total_paid: totalPaid,
        total_pending_debt: totalInvoiced - totalPaid,
      },
      projects: projectBreakdown,
    };
  }

  notifications(accounts = false, detailed = false, userId?: string) {
    return notifications(this.projectRepository, accounts, detailed, userId);
  }

  async setPreference(
    userId: string,
    { occurrence, state }: AlertPreferenceDto,
  ) {
    const alerts = await this.notifications(true, true, userId);
    if (!alerts.some((a) => a.occurrence === occurrence))
      throw new NotFoundException('Alert is no longer active');
    if (state === 'active')
      await this.projectRepository.query(
        'DELETE FROM alert_preferences WHERE user_id=$1 AND occurrence=$2',
        [userId, occurrence],
      );
    else
      await this.projectRepository.query(
        `INSERT INTO alert_preferences(user_id,occurrence,state) VALUES($1,$2,$3)
        ON CONFLICT(user_id,occurrence) DO UPDATE SET state=excluded.state`,
        [userId, occurrence, state],
      );
    return { occurrence, state };
  }

  async changes(userId: string) {
    const rows = await this.projectRepository.query<
      { scope: string; revision: string }[]
    >(
      `SELECT CASE WHEN scope=$1 THEN 'personal' ELSE scope END AS scope,revision
      FROM change_revisions WHERE scope IN ('clients','projects','invoices','project_orders','project_supports','materials','purchase_documents','debts',$1)`,
      ['alerts:' + userId],
    );
    return {
      ...Object.fromEntries(rows.map((row) => [row.scope, row.revision])),
      day: getChileTodayString(),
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
          commercial_sheet: invoice.project.commercial_sheet,
          additional_number: invoice.project.additional_number,
          title: invoice.project.title,
          payment_modality: invoice.project.payment_modality,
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
        // Aggregate installments first so each budget contributes exactly once.
        this.projectRepository.query(
          `
          WITH issued AS (
            SELECT project_id, sum(total_amount) AS billed
            FROM invoices WHERE sii_number IS NOT NULL AND status <> 'CANCELLED'
            GROUP BY project_id
          ), work AS (
            SELECT p.status,coalesce(round(p.agreed_total / 1.19), p.total_net) AS total_net,
              date_trunc('month', p.created_at AT TIME ZONE 'America/Santiago') = $1::date AS registered,
              i.project_id IS NULL AS unbilled,
              greatest(0, coalesce(p.agreed_total, round(p.total_net * 1.19)) - coalesce(i.billed,0)) AS remaining
            FROM projects p LEFT JOIN issued i ON i.project_id=p.id
          )
          SELECT status,count(*)::int AS count, sum(total_net)::float8 AS net,
            count(*) FILTER (WHERE registered)::int AS registered_count,
            coalesce(sum(total_net) FILTER (WHERE registered),0)::float8 AS registered_net,
            count(*) FILTER (WHERE unbilled)::int AS unbilled_count,
            count(*) FILTER (WHERE remaining>0)::int AS remaining_count,
            sum(remaining)::float8 AS remaining_total
          FROM work GROUP BY status
        `,
          [period + '-01'],
        ) as Promise<
          {
            status: ProjectStatus;
            count: number;
            net: number;
            registered_count: number;
            registered_net: number;
            unbilled_count: number;
            remaining_count: number;
            remaining_total: number;
          }[]
        >,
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
          select: { period: true, amount: true, is_paid: true, due_date: true },
          where: [{ period }, { is_paid: false }],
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
      [ProjectStatus.PAID]: 0,
    };
    const budgets = {
      registered_count: 0,
      registered_net: 0,
      pending_net: 0,
      unbilled_count: 0,
      remaining_count: 0,
      remaining_total: 0,
    };
    for (const row of projectCounts) {
      projects[row.status] = row.count;
      budgets.registered_count += row.registered_count;
      budgets.registered_net += row.registered_net;
      if (row.status === ProjectStatus.PENDING) budgets.pending_net = row.net;
      if (row.status === ProjectStatus.COMPLETED) {
        budgets.unbilled_count = row.unbilled_count;
        budgets.remaining_count = row.remaining_count;
        budgets.remaining_total = row.remaining_total;
      }
    }

    const paid = sumAmounts(payments);
    const expenses = {
      paid_count: 0,
      paid_amount: 0,
      pending_count: 0,
      pending_amount: 0,
    };
    const outstanding = {
      count: 0,
      amount: 0,
      overdue_count: 0,
      today_count: 0,
    };
    for (const debt of debts) {
      if (!debt.is_paid) {
        outstanding.count++;
        outstanding.amount += debt.amount;
        if (debt.due_date < today) outstanding.overdue_count++;
        if (debt.due_date === today) outstanding.today_count++;
      }
      if (debt.period !== period) continue;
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
      budgets,
      outstanding,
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
