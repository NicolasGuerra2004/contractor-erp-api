import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { DataSource, ILike, QueryFailedError, Repository } from 'typeorm';
import { ClientsService } from '../clients/clients.service';
import { PaginationDto } from '../common/dto/pagination.dto';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { CreateProjectDetailDto } from './dto/create-project-details.dto';
import { CreateProjectDto } from './dto/create-project.dto';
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

  async findAll(
    paginationDto: PaginationDto,
    search?: string,
  ): Promise<PaginatedResponse<Project>> {
    const { limit = 20, offset = 0 } = paginationDto;
    const trimmedSearch = search?.trim();
    const numericSheet =
      trimmedSearch && !Number.isNaN(Number(trimmedSearch))
        ? Number(trimmedSearch)
        : undefined;

    const [data, total] = await this.projectRepository.findAndCount({
      where: trimmedSearch
        ? [
            { title: ILike(`%${trimmedSearch}%`) },
            { client: { name: ILike(`%${trimmedSearch}%`) } },
            ...(numericSheet !== undefined ? [{ sheet: numericSheet }] : []),
          ]
        : {},
      relations: { client: true },
      take: limit,
      skip: offset,
      order: { created_at: 'DESC' },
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

  async findOneSimple(id: string): Promise<Project> {
    const project = await this.projectRepository.findOne({
      where: { id },
      relations: { client: true },
    });

    if (!project) {
      throw new NotFoundException(`Project with id "${id}" not found`);
    }

    return project;
  }

  async findOne(term: string) {
    let project: Project | null = null;

    if (isUUID(term)) {
      project = await this.projectRepository.findOne({
        where: { id: term },
        relations: {
          client: true,
          details: true,
          materials: true,
          invoices: true,
        },
        order: {
          details: { item_number: 'ASC' },
        },
      });
    } else if (!Number.isNaN(Number(term))) {
      project = await this.projectRepository.findOne({
        where: { sheet: Number(term) },
        relations: {
          client: true,
          details: true,
          materials: true,
          invoices: true,
        },
        order: {
          details: { item_number: 'ASC' },
        },
      });
    }

    if (!project) {
      throw new NotFoundException(`Project with identifier "${term}" not found`);
    }

    return project;
  }

  async update(id: string, updateProjectDto: UpdateProjectDto) {
    const { client_id, details, ...toUpdate } = updateProjectDto;

    if (details !== undefined) {
      this.validateDetailsAmounts(details);
    }

    const currentProject = await this.findOneSimple(id);

    const nextCost = toUpdate.total_cost ?? currentProject.total_cost;
    const nextExpenses =
      toUpdate.general_expenses ?? currentProject.general_expenses;
    const nextUtilities = toUpdate.utilities ?? currentProject.utilities;
    const nextNet = toUpdate.total_net ?? currentProject.total_net;

    this.validateProjectTotals(nextCost, nextExpenses, nextUtilities, nextNet);

    const project = await this.projectRepository.preload({
      id,
      ...toUpdate,
    });

    if (!project) {
      throw new NotFoundException(`Project with id "${id}" not found`);
    }

    if (client_id) {
      project.client = await this.clientsService.findOneById(client_id);
    }

    try {
      await this.dataSource.transaction(async (manager) => {
        if (details !== undefined) {
          await manager
            .createQueryBuilder()
            .delete()
            .from(ProjectDetail)
            .where('project_id = :id', { id })
            .execute();

          project.details = details.map((detail) =>
            manager.create(ProjectDetail, detail),
          );
        }

        await manager.save(project);
      });
    } catch (error) {
      this.handleDBExceptions(error);
    }

    return this.findOne(id);
  }

  async remove(id: string) {
    const project = await this.findOneSimple(id);

    try {
      await this.projectRepository.remove(project);
      return {
        message: `Project sheet #${project.sheet} deleted successfully`,
      };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private validateDetailsAmounts(details: CreateProjectDetailDto[]) {
    for (const item of details) {
      if (item.quantity * item.unit_price !== item.total) {
        throw new BadRequestException(
          `Detail item #${item.item_number} total (${item.total}) must equal quantity (${item.quantity}) * unit_price (${item.unit_price})`,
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