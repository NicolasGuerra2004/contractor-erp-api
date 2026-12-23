import {
  type CreationContext,
  createOnce,
  duplicate,
} from '../common/utils/creation';
import { retireDocument } from '../files/retire-document';
import { searchProjects } from './project-search';
import { documentName } from '../files/helpers/document-state';
import { closureIssues, commercialPrice, preventsClosure } from './commercial';
import { ProjectOrder } from './entities/project-order.entity';
import { DocumentStorage } from '../files/document-storage';
import { FileFolder } from '../files/enums/file-folder.enum';
import { paymentPlan } from './payment-plan';
import { PaymentModality } from './enums/projects-payments.enum';
import { ProjectStatus } from './enums/projects-status.enum';
import {
  billingProgress,
  billingRevision,
  grossWithVat,
  hasValidAdjustmentConfirmation,
  isIssued,
} from './billing';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import {
  DataSource,
  EntityManager,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { ClientsService } from '../clients/clients.service';
import { Client } from '../clients/entities/client.entity';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import {
  checkVersion,
  versionConflict,
  checkVersionedWrite,
} from '../common/utils/version.util';
import { Invoice } from '../invoices/entities/invoice.entity';
import { InvoiceStatus } from '../invoices/enums/invoices-status.enum';
import { CreateProjectDetailDto } from './dto/create-project-details.dto';
import { CreateProjectDto } from './dto/create-project.dto';
import { FindProjectsDto } from './dto/find-projects.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { ProjectDetail } from './entities/project-details.entity';
import { Project } from './entities/project.entity';
import { ProjectClosureAdjustment } from './entities/project-closure-adjustment.entity';

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger('ProjectsService');

  constructor(
    @InjectRepository(Project)
    private readonly projectRepository: Repository<Project>,
    private readonly clientsService: ClientsService,
    private readonly storage: DocumentStorage,
    private readonly dataSource: DataSource,
  ) {}

  async create(createProjectDto: CreateProjectDto, ctx?: CreationContext) {
    const {
      client_id,
      details = [],
      additional_number = 0,
      parent_project_id,
      ...projectData
    } = createProjectDto;

    const prepare = () => {
      if (projectData.status === ProjectStatus.PAID)
        throw new BadRequestException('Paid project requires invoices');
      if (
        (additional_number === 0 && parent_project_id) ||
        (additional_number > 0 && !parent_project_id)
      )
        throw new BadRequestException(
          'An additional project must reference its original project',
        );
      if (projectData.assignee_email && !projectData.assignee?.trim())
        throw new BadRequestException('Missing assignee for email');
      const cost = this.validateDetailsAmounts(details);
      projectData.total_cost ??= cost;
      if (cost !== projectData.total_cost)
        throw new BadRequestException('Invalid details cost');
      this.validateProjectTotals(
        projectData.total_cost ?? 0,
        projectData.general_expenses ?? 0,
        projectData.utilities ?? 0,
        projectData.total_net,
        projectData.markup_bps,
      );

      projectData.payment_plan = paymentPlan(
        projectData.total_net,
        projectData.payment_modality,
        projectData.payment_plan,
      );
      return {
        ...projectData,
        client_id: client_id.toLowerCase(),
        additional_number,
        parent_project_id: parent_project_id?.toLowerCase(),
        status: projectData.status ?? ProjectStatus.PENDING,
        payment_modality:
          projectData.payment_modality ?? PaymentModality.SINGLE_PAYMENT,
        general_expenses: projectData.general_expenses ?? 0,
        utilities: projectData.utilities ?? 0,
        details: details.map((d) =>
          Object.assign({}, d, {
            heading: d.heading ?? false,
            unit: d.unit ?? 'GL',
          }),
        ),
      };
    };
    try {
      return await this.dataSource.transaction(async (manager) => {
        const projects = manager.getRepository(Project);
        return createOnce<Project>(
          manager,
          ctx,
          'projects',
          prepare,
          (id) =>
            projects.findOne({
              where: { id },
              relations: { client: true, details: true, parent_project: true },
            }),
          async () => {
            const client = await this.clientsService.findOneById(
              client_id,
              manager.getRepository(Client),
            );
            let parent: Project | null = null;
            if (parent_project_id) {
              parent = await this.findOneSimple(
                parent_project_id,
                projects,
                true,
              );
              if (
                parent.additional_number !== 0 ||
                parent.sheet !== projectData.sheet ||
                parent.client.id !== client_id
              )
                throw new BadRequestException(
                  'The additional project must use its original project number and client',
                );
            }

            const project = projects.create({
              ...projectData,
              requires_order:
                projectData.requires_order ?? client.requires_order ?? false,
              additional_number,
              parent_project: parent,
              client,
              details: details.map((detail, position) =>
                Object.assign(
                  manager.getRepository(ProjectDetail).create(detail),
                  {
                    position,
                  },
                ),
              ),
            });
            await projects.save(project);
            project.setCommercialSheet();
            return project;
          },
        );
      });
    } catch (error) {
      if (
        ctx &&
        error instanceof QueryFailedError &&
        error.driverError.code === '23505'
      ) {
        const existing = await this.projectRepository.findOneBy({
          sheet: projectData.sheet,
          additional_number,
        });
        if (existing)
          throw duplicate(
            'A project with that folio identifier already exists',
            existing,
          );
      }
      this.handleDBExceptions(error);
    }
  }

  async findAll(query: FindProjectsDto): Promise<
    PaginatedResponse<Project> & {
      counts?: Partial<Record<ProjectStatus, number>>;
    }
  > {
    const {
      limit = 20,
      offset = 0,
      search,
      status,
      month,
      year,
      order,
    } = query;
    const list = this.projectRepository
      .createQueryBuilder('p')
      .innerJoinAndSelect('p.client', 'c');
    const term = search?.trim();
    const rank = term && searchProjects(list, term);
    if (month) list.andWhere('EXTRACT(MONTH FROM p.date) = :month', { month });
    if (year) list.andWhere('EXTRACT(YEAR FROM p.date) = :year', { year });
    const counts: Partial<Record<ProjectStatus, number>> = {};
    if (order) {
      const groups = await list
        .clone()
        .select('p.status', 'status')
        .addSelect('COUNT(*)::int', 'n')
        .groupBy('p.status')
        .getRawMany<{ status: ProjectStatus; n: number }>();
      for (const group of groups) counts[group.status] = group.n;
    }
    if (status) list.andWhere('p.status = :status', { status });
    const total = order
      ? status
        ? (counts[status] ?? 0)
        : Object.values(counts).reduce((a, b) => a + b, 0)
      : await list.getCount();
    if (rank) list.orderBy(rank, 'ASC');
    const data = await list
      .addOrderBy('p.sheet', order ?? 'DESC')
      .addOrderBy('p.additional_number', 'ASC')
      .limit(limit)
      .offset(offset)
      .getMany();
    if (data.length) {
      const invoices = await this.projectRepository.manager
        .createQueryBuilder(Invoice, 'i')
        .select('i.project_id', 'project_id')
        .addSelect('i.sii_number', 'sii_number')
        .addSelect('i.status', 'status')
        .addSelect('i.total_amount', 'total_amount')
        .addSelect('i.pdf_path', 'pdf_path')
        .where('i.project_id IN (:...ids)', { ids: data.map((p) => p.id) })
        .orderBy('i.installment_number', 'ASC')
        .getRawMany<
          Pick<
            Invoice,
            'status' | 'sii_number' | 'total_amount' | 'pdf_path'
          > & { project_id: string }
        >();
      const byProject = new Map<string, typeof invoices>();
      for (const invoice of invoices) {
        const group = byProject.get(invoice.project_id);
        if (group) group.push(invoice);
        else byProject.set(invoice.project_id, [invoice]);
      }
      for (const p of data) {
        const rows = byProject.get(p.id) ?? [];
        const { gross, invoiced, paid, missing } = billingProgress(
          p.total_net,
          rows,
          p.agreed_total,
        );
        Object.assign(p, {
          billing: {
            gross,
            missing,
            invoiced,
            paid,
            numbers: rows.filter(isIssued).map((i) => i.sii_number),
          },
        });
      }
    }
    return { data, meta: { total, limit, offset }, ...(order && { counts }) };
  }

  contacts(clientId: string) {
    return this.projectRepository
      .createQueryBuilder('p')
      .select('p.assignee', 'assignee')
      .addSelect('p.assignee_email', 'assignee_email')
      .where('p.client_id = :clientId AND p.assignee IS NOT NULL', { clientId })
      .distinct(true)
      .orderBy('p.assignee', 'ASC')
      .getRawMany<{ assignee: string; assignee_email: string | null }>();
  }

  async findOneSimple(
    id: string,
    repository = this.projectRepository,
    lock = false,
  ): Promise<Project> {
    const project = await repository.findOne({
      where: { id },
      ...(lock && {
        lock: { mode: 'pessimistic_write' as const, tables: ['projects'] },
      }),
      relations: { client: true },
    });

    if (!project) {
      throw new NotFoundException(`Project with id "${id}" not found`);
    }

    return project;
  }

  async findOne(term: string, repository = this.projectRepository) {
    const identifier = this.parseFolioIdentifier(term);
    const project =
      isUUID(term) || identifier
        ? await repository.findOne({
            where: isUUID(term)
              ? { id: term }
              : identifier?.additional_number === undefined
                ? { sheet: identifier!.sheet, additional_number: 0 }
                : {
                    sheet: identifier.sheet,
                    additional_number: identifier.additional_number,
                  },
            relations: {
              client: true,
              details: true,
              orders: true,
              materials: true,
              invoices: true,
              parent_project: true,
              related_projects: { client: true },
              closure_adjustments: true,
            },
            relationLoadStrategy: 'query',
          })
        : null;

    if (!project) {
      throw new NotFoundException(
        `Project with identifier "${term}" not found`,
      );
    }

    project.details?.sort(
      (a, b) => a.position - b.position || a.id.localeCompare(b.id),
    );
    project.orders.sort((a, b) => a.date.localeCompare(b.date));
    const activeAdjustment = project.closure_adjustments?.find(
      (adjustment) => adjustment.active,
    );
    const progress = billingProgress(
      project.total_net,
      project.invoices,
      project.agreed_total,
    );
    if (preventsClosure(project.commercial_action, progress.difference)) {
      progress.can_close = false;
      progress.can_close_with_adjustment = false;
    }
    if (
      project.requires_order &&
      project.invoices
        .filter(isIssued)
        .some(
          (i) =>
            !project.orders.some((o) => o.number === i.purchase_order_number),
        )
    ) {
      progress.can_close = false;
      progress.can_close_with_adjustment = false;
    }
    if (activeAdjustment) {
      progress.pending_invoice = 0;
      progress.pending_payment = 0;
    }
    return Object.assign(project, {
      progress,
      commercial: commercialPrice(project),
      billing_revision: billingRevision(project.invoices),
      active_closure_adjustment: activeAdjustment ?? null,
    });
  }

  async update(id: string, updateProjectDto: UpdateProjectDto) {
    try {
      return await this.dataSource.transaction((manager) =>
        this.updateInTransaction(id, updateProjectDto, manager),
      );
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private async updateInTransaction(
    id: string,
    {
      expected_version,
      client_id,
      details,
      work_completed_confirmation,
      adjustment_confirmation,
      billing_revision,
      ...toUpdate
    }: UpdateProjectDto,
    manager: EntityManager,
  ) {
    const projects = manager.getRepository(Project);
    const currentProject = await this.findOneSimple(id, projects, true);
    checkVersion(currentProject.version, expected_version);
    const isNewClosure =
      toUpdate.status === ProjectStatus.PAID &&
      currentProject.status !== ProjectStatus.PAID;
    // Closing must use the recorded price and preserve existing OC requirements.
    if (
      isNewClosure &&
      toUpdate.total_net !== undefined &&
      toUpdate.total_net !== currentProject.total_net
    )
      throw new BadRequestException({
        code: 'CLOSURE_BUDGET_CHANGE',
        message:
          'El cierre debe conservar el presupuesto registrado. Si acordaste una rebaja, regístrala antes de cerrar.',
      });
    if (
      isNewClosure &&
      currentProject.requires_order &&
      toUpdate.requires_order === false
    )
      throw new BadRequestException({
        code: 'ORDER_REQUIRED',
        message:
          'El folio exige una OC. Revisa el requisito y los respaldos antes de cerrar.',
      });
    if ((adjustment_confirmation || billing_revision) && !isNewClosure)
      throw new BadRequestException(
        'A closure adjustment confirmation is only valid for a new paid closure',
      );
    if (work_completed_confirmation !== undefined && !isNewClosure)
      throw new BadRequestException(
        'Work completion confirmation is only valid when closing a project',
      );

    const editingBudget =
      details !== undefined ||
      [
        toUpdate.total_net,
        toUpdate.total_cost,
        toUpdate.utilities,
        toUpdate.general_expenses,
        toUpdate.markup_bps,
      ].some((value) => value !== undefined);
    if (
      currentProject.commercial_action &&
      (editingBudget || (client_id && client_id !== currentProject.client.id))
    ) {
      throw new ConflictException({
        code: 'COMMERCIAL_TERMS_ACTIVE',
        message:
          'Revierte la decisión comercial antes de cambiar el presupuesto o el cliente.',
      });
    }
    if (editingBudget) {
      const lines =
        details ?? (await manager.findBy(ProjectDetail, { project: { id } }));
      const cost = this.validateDetailsAmounts(lines);
      if ((toUpdate.total_cost ?? currentProject.total_cost) !== cost)
        throw new BadRequestException('Invalid details cost');
    }

    const contact =
      toUpdate.assignee === undefined
        ? currentProject.assignee
        : toUpdate.assignee;
    const email =
      toUpdate.assignee_email === undefined
        ? currentProject.assignee_email
        : toUpdate.assignee_email;
    if (email && !contact?.trim())
      throw new BadRequestException('Missing assignee for email');
    if (
      client_id &&
      client_id !== currentProject.client.id &&
      (currentProject.additional_number ||
        (await projects.existsBy({ parent_project: { id } })))
    )
      throw new BadRequestException(
        'An additional project must share the original client',
      );
    const changesBilling =
      (client_id !== undefined && client_id !== currentProject.client.id) ||
      (toUpdate.payment_modality !== undefined &&
        toUpdate.payment_modality !== currentProject.payment_modality);

    if (
      changesBilling &&
      (await manager.getRepository(Invoice).existsBy({
        project: { id },
        status: Not(InvoiceStatus.CANCELLED),
      }))
    ) {
      throw new BadRequestException(
        'Cannot change the client or payment modality of a project with active invoices',
      );
    }

    const nextCost = toUpdate.total_cost ?? currentProject.total_cost;
    const nextExpenses =
      toUpdate.general_expenses ?? currentProject.general_expenses;
    const nextUtilities = toUpdate.utilities ?? currentProject.utilities;
    const nextNet = toUpdate.total_net ?? currentProject.total_net;

    if (editingBudget)
      this.validateProjectTotals(
        nextCost,
        nextExpenses,
        nextUtilities,
        nextNet,
        toUpdate.markup_bps === undefined
          ? currentProject.markup_bps
          : toUpdate.markup_bps,
      );
    const mode = toUpdate.payment_modality ?? currentProject.payment_modality;
    const modeChanged = mode !== currentProject.payment_modality;
    const original = currentProject.payment_plan;
    if (
      toUpdate.payment_plan ||
      modeChanged ||
      (original && nextNet !== currentProject.total_net)
    ) {
      // Never silently redistribute negotiated amounts on an older client's budget edit.
      let plan = toUpdate.payment_plan;
      if (!plan && !modeChanged && original) {
        plan =
          mode === PaymentModality.SINGLE_PAYMENT
            ? [
                {
                  amount: grossWithVat(nextNet),
                  expected_date: original[0].expected_date,
                },
              ]
            : original;
      }
      toUpdate.payment_plan = paymentPlan(nextNet, mode, plan);
      if (
        !original &&
        !modeChanged &&
        mode === PaymentModality.DOWN_PAYMENT &&
        (await manager.getRepository(Invoice).existsBy({
          project: { id },
          installment_number: 3,
          status: Not(InvoiceStatus.CANCELLED),
        }))
      )
        throw new BadRequestException(
          'Historical installment outside payment plan',
        );
    }
    const adjustments = manager.getRepository(ProjectClosureAdjustment);
    const reopening =
      currentProject.status === ProjectStatus.PAID &&
      toUpdate.status !== undefined &&
      toUpdate.status !== ProjectStatus.PAID;
    const activeAdjustment =
      reopening ||
      (currentProject.status === ProjectStatus.PAID && editingBudget)
        ? await adjustments.findOneBy({ project: { id }, active: true })
        : null;
    if (currentProject.status === ProjectStatus.PAID && editingBudget) {
      const progress = billingProgress(
        nextNet,
        await manager.findBy(Invoice, { project: { id } }),
      );
      if (
        (activeAdjustment &&
          (!progress.can_close_with_adjustment ||
            progress.difference !== activeAdjustment.difference)) ||
        (!activeAdjustment && !progress.can_close)
      )
        throw new BadRequestException(
          'Reopen the paid project before changing its accepted billing balance',
        );
    }

    if (
      currentProject.status === ProjectStatus.PAID &&
      !reopening &&
      toUpdate.requires_order !== undefined &&
      toUpdate.requires_order !== currentProject.requires_order
    )
      throw new BadRequestException(
        'Reopen paid project before changing order requirements',
      );
    if (isNewClosure) {
      if (!work_completed_confirmation)
        throw new BadRequestException(
          'Confirm that the work is finished before closing the project',
        );
      if (currentProject.status !== ProjectStatus.COMPLETED)
        throw new BadRequestException(
          'Complete the work before closing the project as paid',
        );
      await this.applyPaidClosure(
        manager,
        currentProject,
        adjustment_confirmation,
        billing_revision,
        toUpdate.requires_order ?? currentProject.requires_order,
      );
    } else if (reopening && activeAdjustment) {
      await adjustments.update({ id: activeAdjustment.id }, { active: false });
    }

    if (client_id) {
      await this.clientsService.findOneById(
        client_id,
        manager.getRepository(Client),
      );
    }

    const result = await projects.update(
      { id, version: expected_version },
      {
        ...toUpdate,
        ...(client_id && { client: { id: client_id } }),
        version: expected_version + 1,
      },
    );
    checkVersionedWrite(result);

    if (details !== undefined) {
      await manager.delete(ProjectDetail, { project: { id } });
      if (details.length) {
        const rows = manager.create(
          ProjectDetail,
          details.map((d, position) => Object.assign({}, d, { position })),
        );
        for (const row of rows) row.project = currentProject;
        await manager.insert(ProjectDetail, rows);
      }
    }

    return this.findOne(id, projects);
  }

  private async applyPaidClosure(
    manager: EntityManager,
    currentProject: Project,
    confirmation: UpdateProjectDto['adjustment_confirmation'],
    revision?: string,
    requiresOrder?: boolean | null,
  ) {
    const { id } = currentProject;
    const adjustments = manager.getRepository(ProjectClosureAdjustment);
    const issued = await manager.findBy(Invoice, { project: { id } });
    if (revision && revision !== billingRevision(issued)) versionConflict();
    const progress = billingProgress(
      currentProject.total_net,
      issued,
      currentProject.agreed_total,
    );
    const [issue] = closureIssues(progress, currentProject.commercial_action);
    if (issue) throw new BadRequestException(issue);
    if (progress.can_close && confirmation)
      throw new BadRequestException(
        'An adjustment confirmation is not needed for an exact closure',
      );
    if (progress.can_close_with_adjustment) {
      if (
        !confirmation ||
        !hasValidAdjustmentConfirmation(progress, confirmation)
      )
        throw new BadRequestException(
          'Confirm the exact billing difference and provide an adjustment reason',
        );
      await adjustments.save(
        adjustments.create({
          project: currentProject,
          difference: progress.difference,
          reason: confirmation.reason.trim(),
          active: true,
        }),
      );
    }
    if (requiresOrder) {
      const orders = await manager.findBy(ProjectOrder, { project: { id } });
      for (const number of new Set(
        issued.filter(isIssued).map((i) => i.purchase_order_number),
      )) {
        const order = orders.find((o) => o.number === number);
        const file = documentName(FileFolder.ORDERS, order?.pdf_path);
        if (
          !file?.toLowerCase().endsWith('.pdf') ||
          !(await this.storage.hasFile(FileFolder.ORDERS, file))
        )
          throw new BadRequestException({
            code: 'ORDER_REQUIRED',
            message: 'Revisa la OC y su PDF para cada factura del folio.',
          });
      }
    }
    // Recheck only at closure. A stored path can outlive its object.
    for (const invoice of issued.filter(isIssued)) {
      const name = documentName(FileFolder.INVOICES, invoice.pdf_path);
      if (
        !name?.toLowerCase().endsWith('.pdf') ||
        !(await this.storage.hasFile(FileFolder.INVOICES, name))
      )
        throw new BadRequestException({
          code: 'INVOICE_PDF',
          message: 'Paid project invoice PDF unavailable',
        });
    }
  }

  async remove(id: string, expectedVersion: number, actor: string) {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const projects = manager.getRepository(Project);
        const project = await this.findOneSimple(id, projects, true);
        checkVersion(project.version, expectedVersion);
        if (await projects.existsBy({ parent_project: { id } }))
          throw new BadRequestException(
            'Resolve the related additional projects before deleting the original',
          );

        const result = await projects.delete({ id, version: expectedVersion });
        checkVersionedWrite(result);
        await retireDocument(
          manager,
          FileFolder.PROJECTS,
          id,
          project.pdf_path,
          actor,
        );
        return {
          message: `Project sheet #${project.commercial_sheet} deleted successfully`,
        };
      });
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private parseFolioIdentifier(value: string) {
    const match = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(value);
    if (!match) return null;
    const sheet = Number(match[1]);
    const additional_number =
      match[2] === undefined ? undefined : Number(match[2]);
    if (
      !Number.isSafeInteger(sheet) ||
      sheet > 2147483647 ||
      (additional_number !== undefined &&
        (!Number.isSafeInteger(additional_number) ||
          additional_number > 2147483647))
    )
      return null;
    return { sheet, additional_number };
  }

  private validateDetailsAmounts(details: CreateProjectDetailDto[]) {
    const itemNumbers = new Set<string>();
    let cost = 0;
    if (!details.some((d) => !d.heading))
      throw new BadRequestException('Missing monetary details');
    for (const item of details) {
      if (itemNumbers.has(String(item.item_number))) {
        throw new BadRequestException(
          `Duplicate detail item #${item.item_number}`,
        );
      }
      itemNumbers.add(String(item.item_number));
      if (
        item.heading
          ? item.quantity !== 0 || item.unit_price !== 0 || item.total !== 0
          : item.quantity < 0.01
      )
        throw new BadRequestException(
          'Invalid detail item quantity or heading',
        );
      cost += item.total;
      // Convert to hundredths before multiplying. Reject extra decimals instead of rounding them.
      const hundredths = Math.round(item.quantity * 100);
      if (hundredths / 100 !== item.quantity) {
        throw new BadRequestException(
          'Quantity must have at most two decimal places',
        );
      }
      const rounded =
        (BigInt(hundredths) * BigInt(item.unit_price) + 50n) / 100n;
      if (rounded !== BigInt(item.total)) {
        throw new BadRequestException(
          `Detail item #${item.item_number} total (${item.total}) must equal the rounded product of quantity (${item.quantity}) * unit_price (${item.unit_price})`,
        );
      }
    }
    return cost;
  }

  private validateProjectTotals(
    totalCost: number,
    generalExpenses: number,
    utilities: number,
    totalNet: number,
    markup?: number | null,
  ) {
    if (
      markup != null &&
      (BigInt(totalCost) * BigInt(markup) + 5000n) / 10000n !==
        BigInt(generalExpenses + utilities)
    )
      throw new BadRequestException('Project total_net markup does not match');
    const breakdownSum = totalCost + generalExpenses + utilities;
    if (breakdownSum !== totalNet || breakdownSum > 2147483647) {
      throw new BadRequestException(
        `Project total_net (${totalNet}) must equal total_cost + general_expenses + utilities (${breakdownSum})`,
      );
    }
  }

  private handleDBExceptions(error: unknown): never {
    if (error instanceof HttpException) throw error;
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as {
        code?: string;
        constraint?: string;
      };

      if (driverError?.code === '23505') {
        throw new ConflictException(
          'A project with that folio identifier already exists',
        );
      }

      if (driverError?.code === '23503') {
        if (driverError.constraint === 'project_supports_project_id_fkey')
          throw new ConflictException(
            'El folio tiene respaldos de obra. Consérvalo para mantener su historial.',
          );
        if (
          driverError.constraint ===
          'project_commercial_decisions_project_id_fkey'
        )
          throw new ConflictException(
            'El folio conserva un historial comercial. Puedes cancelarlo en lugar de eliminarlo.',
          );
        throw new BadRequestException(
          'Cannot delete project because it has associated invoices',
        );
      }
    }

    this.logger.error('Project database operation failed');
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}
