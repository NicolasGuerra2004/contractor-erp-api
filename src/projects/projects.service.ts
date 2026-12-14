import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { DataSource, Repository } from 'typeorm';
import { ClientsService } from '../clients/clients.service';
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

    const client = await this.clientsService.findOne(client_id);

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

  async findAll() {
    return this.projectRepository.find({
      relations: { client: true },
      order: { created_at: 'DESC' },
    });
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
      });
    }

    if (!project) {
      throw new NotFoundException(`Project with identifier "${term}" not found`);
    }

    return project;
  }

  async update(id: string, updateProjectDto: UpdateProjectDto) {
    const { client_id, details, ...toUpdate } = updateProjectDto;

    const project = await this.projectRepository.preload({
      id,
      ...toUpdate,
    });

    if (!project) {
      throw new NotFoundException(`Project with id "${id}" not found`);
    }

    if (client_id) {
      project.client = await this.clientsService.findOne(client_id);
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      if (details !== undefined) {
        await queryRunner.manager
          .createQueryBuilder()
          .delete()
          .from(ProjectDetail)
          .where('project_id = :id', { id })
          .execute();

        project.details = details.map((detail) =>
          this.projectDetailRepository.create(detail),
        );
      }

      await queryRunner.manager.save(project);
      await queryRunner.commitTransaction();
      await queryRunner.release();

      return this.findOne(id);
    } catch (error) {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
      this.handleDBExceptions(error);
    }
  }

  async remove(id: string) {
    const project = await this.findOne(id);

    try {
      await this.projectRepository.remove(project);
      return { message: `Project sheet #${project.sheet} deleted successfully` };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private handleDBExceptions(error: any): never {
    if (error.code === '23505') {
      throw new BadRequestException(error.detail);
    }

    if (error.code === '23503') {
      throw new BadRequestException(
        'Cannot delete project because it has associated invoices',
      );
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}