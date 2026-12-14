import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectsService } from '../projects/projects.service';
import { CreateMaterialDto } from './dto/create-material.dto';
import { UpdateMaterialDto } from './dto/update-material.dto';
import { Material } from './entities/material.entity';

@Injectable()
export class MaterialsService {
  private readonly logger = new Logger('MaterialsService');

  constructor(
    @InjectRepository(Material)
    private readonly materialRepository: Repository<Material>,
    private readonly projectsService: ProjectsService,
  ) {}

  async create(createMaterialDto: CreateMaterialDto) {
    const { project_id, ...materialData } = createMaterialDto;

    const project = await this.projectsService.findOne(project_id);

    try {
      const material = this.materialRepository.create({
        ...materialData,
        receipt_number: materialData.receipt_number.trim(),
        project,
      });

      await this.materialRepository.save(material);
      return material;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(projectId?: string) {
    return this.materialRepository.find({
      where: projectId ? { project: { id: projectId } } : {},
      relations: { project: true },
      order: { purchase_date: 'DESC' },
    });
  }

  async findOne(id: string) {
    const material = await this.materialRepository.findOne({
      where: { id },
      relations: { project: true },
    });

    if (!material) {
      throw new NotFoundException(`Material with id "${id}" not found`);
    }

    return material;
  }

  async update(id: string, updateMaterialDto: UpdateMaterialDto) {
    const { project_id, ...toUpdate } = updateMaterialDto;

    const material = await this.materialRepository.preload({
      id,
      ...toUpdate,
      ...(toUpdate.receipt_number && {
        receipt_number: toUpdate.receipt_number.trim(),
      }),
    });

    if (!material) {
      throw new NotFoundException(`Material with id "${id}" not found`);
    }

    if (project_id) {
      material.project = await this.projectsService.findOne(project_id);
    }

    try {
      await this.materialRepository.save(material);
      return material;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async remove(id: string) {
    const material = await this.findOne(id);

    try {
      await this.materialRepository.remove(material);
      return {
        message: `Material receipt "${material.receipt_number}" deleted successfully`,
      };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private handleDBExceptions(error: any): never {
    if (error.code === '23505') {
      throw new BadRequestException(error.detail);
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}