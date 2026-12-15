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
  ILike,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { ClientsService } from '../clients/clients.service';
import { Client } from '../clients/entities/client.entity';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { parsePositiveInt } from '../common/utils/parse-positive-int.util';
import {
  checkVersion,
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

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger('ProjectsService');

  constructor(
    @InjectRepository(Project)
    private readonly projectRepository: Repository<Project>,
    @InjectRepository(ProjectDetail)
    private readonly projectDetailRepository: Repository<ProjectDetail>,
    private readonly clientsService: ClientsService,
    private readonly dataSource: DataSource,
  ) {}

  async create(createProjectDto: CreateProjectDto) {
    const { client_id, details = [], ...projectData } = createProjectDto;

    this.validateDetailsAmounts(details);
    this.validateProjectTotals(
      projectData.total_cost ?? 0,
      projectData.general_expenses ?? 0,
      projectData.utilities ?? 0,
      projectData.total_net,
    );

    const client = await this.clientsService.findOneById(client_id);

    try {
      const project = this.projectRepository.create({
        ...projectData,
        client,
        details: details.map((detail) =>
          this.projectDetailRepository.create(detail),
        ),
      });

      await this.projectRepository.save(project);
      return project;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(query: FindProjectsDto): Promise<PaginatedResponse<Project>> {
    const { limit = 20, offset = 0, search, status } = query;
    const trimmedSearch = search?.trim();
    const numericSheet = parsePositiveInt(trimmedSearch ?? '');
    const baseFilter = status ? { status } : {};

    const [data, total] = await this.projectRepository.findAndCount({
      where: trimmedSearch
        ? [
            { ...baseFilter, title: ILike(`%${trimmedSearch}%`) },
            { ...baseFilter, client: { name: ILike(`%${trimmedSearch}%`) } },
            ...(numericSheet !== null
              ? [{ ...baseFilter, sheet: numericSheet }]
              : []),
          ]
        : baseFilter,
      relations: { client: true },
      take: limit,
      skip: offset,
      order: { created_at: 'DESC', id: 'ASC' },
    });

    return {
      data,
      meta: {
        total,
        limit,
        offset,
      },
    };
  }

  async findOneSimple(
    id: string,
    repository = this.projectRepository,
  ): Promise<Project> {
    const project = await repository.findOne({
      where: { id },
      relations: { client: true },
    });

    if (!project) {
      throw new NotFoundException(`Project with id "${id}" not found`);
    }

    return project;
  }

  async findOne(term: string, repository = this.projectRepository) {
    const sheet = parsePositiveInt(term);
    const project =
      isUUID(term) || sheet !== null
        ? await repository.findOne({
            where: sheet !== null ? { sheet } : { id: term },
            relations: {
              client: true,
              details: true,
              materials: true,
              invoices: true,
            },
            order: { details: { item_number: 'ASC' } },
          })
        : null;

    if (!project) {
      throw new NotFoundException(
        `Project with identifier "${term}" not found`,
      );
    }

    return project;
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
    { expected_version, client_id, details, ...toUpdate }: UpdateProjectDto,
    manager: EntityManager,
  ) {
    const projects = manager.getRepository(Project);
    const currentProject = await this.findOneSimple(id, projects);
    checkVersion(currentProject.version, expected_version);

    if (details !== undefined) {
      this.validateDetailsAmounts(details);
    }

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

    this.validateProjectTotals(nextCost, nextExpenses, nextUtilities, nextNet);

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
        const rows = manager.create(ProjectDetail, details);
        for (const row of rows) row.project = currentProject;
        await manager.insert(ProjectDetail, rows);
      }
    }

    return this.findOne(id, projects);
  }

  async remove(id: string, expectedVersion: number) {
    const project = await this.findOneSimple(id);
    checkVersion(project.version, expectedVersion);

    try {
      const result = await this.projectRepository.delete({
        id,
        version: expectedVersion,
      });
      checkVersionedWrite(result);
      return {
        message: `Project sheet #${project.sheet} deleted successfully`,
      };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private validateDetailsAmounts(details: CreateProjectDetailDto[]) {
    const itemNumbers = new Set<number>();
    for (const item of details) {
      if (itemNumbers.has(item.item_number)) {
        throw new BadRequestException(
          `Duplicate detail item #${item.item_number}`,
        );
      }
      itemNumbers.add(item.item_number);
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
  }

  private validateProjectTotals(
    totalCost: number,
    generalExpenses: number,
    utilities: number,
    totalNet: number,
  ) {
    const breakdownSum = totalCost + generalExpenses + utilities;
    if (breakdownSum > 0 && breakdownSum !== totalNet) {
      throw new BadRequestException(
        `Project total_net (${totalNet}) must equal total_cost + general_expenses + utilities (${breakdownSum})`,
      );
    }
  }

  private handleDBExceptions(error: unknown): never {
    if (error instanceof HttpException) throw error;
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string };

      if (driverError?.code === '23505') {
        throw new ConflictException(
          'A project with that sheet number already exists',
        );
      }

      if (driverError?.code === '23503') {
        throw new BadRequestException(
          'Cannot delete project because it has associated invoices',
        );
      }
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}
