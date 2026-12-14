import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, ILike, QueryFailedError, Repository } from 'typeorm';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { cleanRut } from '../common/utils/rut.util';
import { Project } from '../projects/entities/project.entity';
import { ProjectsService } from '../projects/projects.service';
import { CreateMaterialAllocationDto } from './dto/create-material-allocation.dto';
import { CreateMaterialDto } from './dto/create-material.dto';
import { FindMaterialsDto } from './dto/find-materials.dto';
import { UpdateMaterialDto } from './dto/update-material.dto';
import { Material } from './entities/material.entity';
import { PurchaseDocument } from './entities/purchase-document.entity';
import { PurchaseDocumentType } from './enums/purchase-document-type.enum';

@Injectable()
export class MaterialsService {
  private readonly logger = new Logger('MaterialsService');

  constructor(
    @InjectRepository(PurchaseDocument)
    private readonly purchaseDocumentRepository: Repository<PurchaseDocument>,
    @InjectRepository(Material)
    private readonly materialRepository: Repository<Material>,
    private readonly projectsService: ProjectsService,
    private readonly dataSource: DataSource,
  ) {}

  async create(createMaterialDto: CreateMaterialDto) {
    const { allocations, ...documentData } = createMaterialDto;

    this.validateDocumentAmounts(
      documentData.net_amount,
      documentData.iva_amount,
      documentData.total_amount,
    );
    this.validateAllocationsSum(allocations, documentData.net_amount);

    const documentNumber = documentData.document_number.trim();
    const supplierRut = documentData.supplier_rut
      ? cleanRut(documentData.supplier_rut)
      : undefined;
    const documentType =
      documentData.document_type ?? PurchaseDocumentType.INVOICE;
    await this.ensureUniqueDocument(supplierRut, documentType, documentNumber);
    const resolvedAllocations = await this.resolveAllocations(allocations);

    try {
      const savedDocument = await this.dataSource.transaction(
        async (manager) => {
          const document = manager.create(PurchaseDocument, {
            ...documentData,
            document_number: documentNumber,
            document_type: documentType,
            supplier_rut: supplierRut,
            allocations: resolvedAllocations.map(({ project, allocation }) =>
              manager.create(Material, {
                description: allocation.description.trim(),
                net_amount: allocation.net_amount,
                project,
              }),
            ),
          });

          return manager.save(document);
        },
      );

      return this.findOne(savedDocument.id);
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(
    query: FindMaterialsDto,
  ): Promise<PaginatedResponse<PurchaseDocument>> {
    const { limit = 20, offset = 0, projectId, search } = query;
    const trimmedSearch = search?.trim();

    const baseFilter = projectId
      ? { allocations: { project: { id: projectId } } }
      : {};

    const [data, total] = await this.purchaseDocumentRepository.findAndCount({
      where: trimmedSearch
        ? [
            { ...baseFilter, document_number: ILike(`%${trimmedSearch}%`) },
            { ...baseFilter, supplier: ILike(`%${trimmedSearch}%`) },
          ]
        : baseFilter,
      relations: {
        allocations: {
          project: true,
        },
      },
      take: limit,
      skip: offset,
      order: { purchase_date: 'DESC' },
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

  async findByProject(projectId: string) {
    await this.projectsService.findOneSimple(projectId);

    return this.materialRepository.find({
      where: { project: { id: projectId } },
      relations: { purchase_document: true },
      order: { created_at: 'DESC' },
    });
  }

  async findOne(id: string) {
    const document = await this.purchaseDocumentRepository.findOne({
      where: { id },
      relations: {
        allocations: {
          project: true,
        },
      },
    });

    if (!document) {
      throw new NotFoundException(
        `Purchase document with id "${id}" not found`,
      );
    }

    return document;
  }

  async update(id: string, updateMaterialDto: UpdateMaterialDto) {
    const { allocations, ...toUpdate } = updateMaterialDto;

    const currentDocument = await this.findOne(id);

    const nextNet = toUpdate.net_amount ?? currentDocument.net_amount;
    const nextIva = toUpdate.iva_amount ?? currentDocument.iva_amount;
    const nextTotal = toUpdate.total_amount ?? currentDocument.total_amount;

    this.validateDocumentAmounts(nextNet, nextIva, nextTotal);

    if (allocations !== undefined) {
      this.validateAllocationsSum(allocations, nextNet);
    } else {
      const currentAllocatedSum = currentDocument.allocations.reduce(
        (acc, item) => acc + item.net_amount,
        0,
      );
      if (currentAllocatedSum !== nextNet) {
        throw new BadRequestException(
          `Existing allocations sum (${currentAllocatedSum}) does not match updated net_amount (${nextNet}); send updated allocations`,
        );
      }
    }

    const resolvedAllocations =
      allocations !== undefined
        ? await this.resolveAllocations(allocations)
        : undefined;

    const document = await this.purchaseDocumentRepository.preload({
      id,
      ...toUpdate,
      ...(toUpdate.document_number && {
        document_number: toUpdate.document_number.trim(),
      }),
      ...(toUpdate.supplier_rut && {
        supplier_rut: cleanRut(toUpdate.supplier_rut),
      }),
    });

    if (!document) {
      throw new NotFoundException(
        `Purchase document with id "${id}" not found`,
      );
    }

    await this.ensureUniqueDocument(
      document.supplier_rut,
      document.document_type,
      document.document_number,
      id,
    );

    try {
      await this.dataSource.transaction(async (manager) => {
        if (resolvedAllocations !== undefined) {
          await manager
            .createQueryBuilder()
            .delete()
            .from(Material)
            .where('purchase_document_id = :id', { id })
            .execute();

          document.allocations = resolvedAllocations.map(
            ({ project, allocation }) =>
              manager.create(Material, {
                description: allocation.description.trim(),
                net_amount: allocation.net_amount,
                project,
              }),
          );
        }

        await manager.save(document);
      });

      return this.findOne(id);
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async remove(id: string) {
    const document = await this.findOne(id);

    try {
      await this.purchaseDocumentRepository.remove(document);
      return {
        message: `Purchase document "${document.document_number}" deleted successfully`,
      };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private async ensureUniqueDocument(
    supplierRut: string | undefined,
    documentType: PurchaseDocumentType,
    documentNumber: string,
    currentId?: string,
  ) {
    if (!documentNumber)
      throw new BadRequestException('Document number is required');
    if (!supplierRut) return;
    const existing = await this.purchaseDocumentRepository.findOne({
      select: { id: true },
      where: {
        supplier_rut: supplierRut,
        document_type: documentType,
        document_number: documentNumber,
      },
    });
    if (existing && existing.id !== currentId) {
      throw new ConflictException('Duplicate purchase document record');
    }
  }

  private async resolveAllocations(allocations: CreateMaterialAllocationDto[]) {
    const resolved: Array<{
      project: Project;
      allocation: CreateMaterialAllocationDto;
    }> = [];

    for (const allocation of allocations) {
      const project = await this.projectsService.findOneSimple(
        allocation.project_id,
      );
      resolved.push({ project, allocation });
    }

    return resolved;
  }

  private validateDocumentAmounts(
    netAmount: number,
    ivaAmount: number,
    totalAmount: number,
  ) {
    if (netAmount + ivaAmount !== totalAmount) {
      throw new BadRequestException(
        `Document total_amount (${totalAmount}) must equal net_amount (${netAmount}) + iva_amount (${ivaAmount})`,
      );
    }
  }

  private validateAllocationsSum(
    allocations: CreateMaterialAllocationDto[],
    netAmount: number,
  ) {
    const allocatedSum = allocations.reduce(
      (acc, item) => acc + item.net_amount,
      0,
    );

    if (allocatedSum !== netAmount) {
      throw new BadRequestException(
        `Sum of allocated net_amount (${allocatedSum}) must equal document net_amount (${netAmount})`,
      );
    }
  }

  private handleDBExceptions(error: unknown): never {
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string };

      if (driverError?.code === '23505') {
        throw new ConflictException('Duplicate purchase document record');
      }
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}
