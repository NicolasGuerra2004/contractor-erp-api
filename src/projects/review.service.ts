import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { cleanRut } from '../common/utils/rut.util';
import { matchesReceipt } from '../common/utils/creation';
import { DocumentStorage } from '../files/document-storage';
import { FileFolder } from '../files/enums/file-folder.enum';
import { documentState } from '../files/helpers/document-state';
import { ProjectSupport } from '../files/project-support.entity';
import { issueOrderProblem } from '../invoices/invoice-policy';
import { InvoicesService } from '../invoices/invoices.service';
import { isIssued } from './billing';
import { closureIssues } from './commercial';
import { DistributionDto, ReviewDto } from './dto/review.dto';
import { Project } from './entities/project.entity';
import { ProjectStatus } from './enums/projects-status.enum';
import { ProjectsService } from './projects.service';

async function optional<T>(load: () => Promise<T>) {
  try {
    return await load();
  } catch (error) {
    if (error instanceof NotFoundException) return null;
    throw error;
  }
}

@Injectable()
export class ReviewService {
  constructor(
    private readonly db: DataSource,
    private readonly projects: ProjectsService,
    private readonly invoices: InvoicesService,
    private readonly storage: DocumentStorage,
  ) {}

  async distribution(input: DistributionDto) {
    const ids = input.allocations.map((row) => row.project_id.toLowerCase());
    const sum = input.allocations.reduce((a, b) => a + b.amount, 0);
    const issues: string[] = [];
    if (sum !== input.total_amount) issues.push('TOTAL_MISMATCH');
    if (new Set(ids).size !== ids.length) issues.push('DUPLICATE_PROJECT');
    const rows = await this.db.manager.find(Project, {
      where: { id: In(ids) },
      relations: { client: true },
    });
    const byId = new Map(rows.map((p) => [p.id, p]));
    if (ids.some((id) => !byId.has(id))) issues.push('PROJECT_NOT_FOUND');
    if (new Set(rows.map((p) => cleanRut(p.client.rut))).size > 1)
      issues.push('RECEIVER_CONFLICT');
    const existing = await optional(() =>
      this.invoices.findOne(String(input.sii_number)),
    );
    if (existing) issues.push('SII_EXISTS');
    return {
      valid: !issues.length,
      requires_review: true,
      issues,
      sii_number: input.sii_number,
      total_amount: input.total_amount,
      allocated_total: sum,
      existing: existing
        ? {
            id: existing.id,
            version: existing.version,
            folio: existing.project.commercial_sheet,
          }
        : null,
      allocations: input.allocations.map((a, i) => ({
        amount: a.amount,
        project_id: a.project_id,
        folio: byId.get(ids[i])?.commercial_sheet ?? null,
        rut: byId.get(ids[i])?.client.rut ?? null,
      })),
    };
  }

  async review(input: ReviewDto, actor: string, key?: string) {
    if (
      (!input.folio && !input.sii_number) ||
      input.folio?.split('-').some((n) => Number(n) > 2147483647)
    )
      throw new BadRequestException(
        'Indica un folio completo o un número SII válido.',
      );
    const invoice = input.sii_number
      ? await optional(() => this.invoices.findOne(String(input.sii_number)))
      : null;
    const term = input.folio ?? invoice?.project.id;
    const p = term ? await optional(() => this.projects.findOne(term)) : null;
    const conflicts: {
      field: string;
      proposed: string | number;
      registered: string | number | null;
    }[] = [];
    function compare(
      field: string,
      proposed: string | number | undefined,
      actual: string | number | undefined | null,
    ) {
      if (proposed !== undefined && proposed !== actual)
        conflicts.push({ field, proposed, registered: actual ?? null });
    }
    const documents: {
      kind: string;
      id: string;
      version?: number;
      state: Awaited<ReturnType<typeof documentState>>;
      reference?: string | null;
    }[] = [];
    const inspect = async (
      kind: string,
      folder: FileFolder,
      row: { id: string; version?: number; pdf_path?: string },
      reference?: string | null,
    ) => {
      const state = await documentState(this.storage, folder, row.pdf_path);
      documents.push({
        kind,
        id: row.id,
        version: row.version,
        state,
        reference,
      });
      return state;
    };
    if (invoice) {
      compare('invoice.folio', input.folio, invoice.project.commercial_sheet);
      compare(
        'invoice.purchase_order_number',
        input.purchase_order_number?.trim(),
        invoice.purchase_order_number,
      );
      compare('invoice.net_amount', input.invoice_net, invoice.net_amount);
      compare(
        'invoice.total_amount',
        input.invoice_total,
        invoice.total_amount,
      );
      if (!p || p.id !== invoice.project.id || !isIssued(invoice))
        await inspect(
          'INVOICE',
          FileFolder.INVOICES,
          invoice,
          String(invoice.sii_number),
        );
    }
    const closing = new Set<string>(),
      billing = new Set<string>();
    if (invoice) billing.add('SII_EXISTS');
    if (!p) {
      closing.add('PROJECT_NOT_FOUND');
      billing.add('PROJECT_NOT_FOUND');
    } else {
      compare(
        'client.rut',
        input.rut ? cleanRut(input.rut) : undefined,
        cleanRut(p.client.rut),
      );
      compare('title', input.title?.trim(), p.title.trim());
      compare('work_place', input.work_place?.trim(), p.work_place?.trim());
      compare('project.total_net', input.project_net, p.total_net);
      compare(
        'project.original_total',
        input.project_total,
        p.commercial.original_total,
      );
      await inspect('BUDGET', FileFolder.PROJECTS, p);
      if (p.status !== ProjectStatus.COMPLETED) closing.add('NOT_COMPLETED');
      if (p.status === ProjectStatus.PAID) billing.add('REOPEN_PROJECT');
      for (const issue of closureIssues(p.progress, p.commercial_action))
        closing.add(issue.code);
      const order =
        input.purchase_order_number?.trim() ??
        (invoice?.project.id === p.id
          ? invoice.purchase_order_number
          : undefined);
      const problem = issueOrderProblem(
        p.requires_order,
        true,
        order,
        p.orders.some((o) => o.number === order),
      );
      if (problem) billing.add(problem.code);
      if (
        !invoice &&
        input.invoice_total !== undefined &&
        p.progress.invoiced + input.invoice_total > p.progress.gross
      )
        billing.add('BILLING_EXCESS');
      for (const i of p.invoices.filter(isIssued)) {
        if (
          (await inspect(
            'INVOICE',
            FileFolder.INVOICES,
            i,
            String(i.sii_number),
          )) !== 'AVAILABLE'
        )
          closing.add('INVOICE_PDF');
      }
      const required = new Set(
        p.requires_order
          ? p.invoices.filter(isIssued).map((i) => i.purchase_order_number)
          : [],
      );
      for (const o of p.orders) {
        const state = await inspect('ORDER', FileFolder.ORDERS, o, o.number);
        if (required.has(o.number) && state === 'AVAILABLE')
          required.delete(o.number);
      }
      if (required.size || (p.requires_order && !p.orders.length))
        closing.add('ORDER_REQUIRED');
      if (
        (order && !p.orders.some((o) => o.number === order)) ||
        (!order && p.requires_order && !p.orders.length)
      )
        documents.push({
          kind: 'ORDER',
          id: p.id,
          state: 'NOT_ATTACHED',
          reference: order,
        });
      if (closing.size) {
        p.progress.can_close = false;
        p.progress.can_close_with_adjustment = false;
      }
      const supports = await this.db.manager.findBy(ProjectSupport, {
        project_id: p.id,
      });
      for (const s of supports)
        await inspect(s.kind, FileFolder.SUPPORTS, s, s.reference);
      if (
        input.support_kind &&
        !supports.some((s) => s.kind === input.support_kind)
      )
        documents.push({
          kind: input.support_kind,
          id: p.id,
          state: 'NOT_ATTACHED',
        });
    }
    const target = invoice ?? p;
    const selected = documents.find((d) => d.id === target?.id);
    const missing = documents.filter((d) => d.state !== 'AVAILABLE');
    const state = conflicts.length
      ? 'CONFLICT'
      : missing.some((d) => d.state === 'UNAVAILABLE')
        ? 'STORAGE_UNAVAILABLE'
        : !p || (input.sii_number && !invoice)
          ? 'NOT_FOUND'
          : missing.length
            ? 'INCOMPLETE'
            : 'COMPLETE';
    const action =
      state === 'CONFLICT'
        ? 'REVIEW'
        : state === 'STORAGE_UNAVAILABLE'
          ? 'RETRY_READ'
          : state === 'NOT_FOUND'
            ? 'CHECK_BEFORE_CREATE'
            : selected && selected.state !== 'AVAILABLE'
              ? 'RESUME_ATTACHMENT'
              : missing.length
                ? 'REVIEW_DOCUMENTS'
                : 'USE_EXISTING';
    return {
      state,
      creation_confirmed:
        key === undefined
          ? undefined
          : await matchesReceipt(
              this.db.manager,
              actor,
              input.sii_number ? 'invoices' : 'projects',
              key,
              input.sii_number ? invoice?.id : p?.id,
            ),
      action,
      conflicts,
      documents,
      project: p
        ? {
            id: p.id,
            version: p.version,
            status: p.status,
            folio: p.commercial_sheet,
            rut: p.client.rut,
            title: p.title,
            work_place: p.work_place ?? null,
            billing_revision: p.billing_revision,
            commercial: p.commercial,
            progress: p.progress,
            requires_order: p.requires_order,
          }
        : null,
      invoice: invoice
        ? {
            id: invoice.id,
            version: invoice.version,
            sii_number: invoice.sii_number,
            status: invoice.status,
            folio: invoice.project.commercial_sheet,
            total_amount: invoice.total_amount,
          }
        : null,
      billing_blockers: [...billing],
      closure_blockers: [...closing],
      needs_minor_confirmation: p?.progress.can_close_with_adjustment ?? false,
    };
  }
}
