import { retireDocument } from '../files/retire-document';
import { FileFolder } from '../files/enums/file-folder.enum';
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
import {
  DataSource,
  EntityManager,
  ILike,
  In,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { cleanRut, validateChileanRut } from '../common/utils/rut.util';
import {
  checkVersion,
  checkVersionedWrite,
} from '../common/utils/version.util';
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

    try {
      const savedDocument = await this.dataSource.transaction(
        async (manager) => {
          const resolvedAllocations = await this.resolveAllocations(
            allocations,
            manager,
          );
          const document = manager.create(PurchaseDocument, {
            ...documentData,
            document_number: documentNumber,
            document_type: documentType,
            supplier_rut: supplierRut,
            allocations: resolvedAllocations,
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
      order: { purchase_date: 'DESC', id: 'ASC' },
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

  async findOne(id: string, repository = this.purchaseDocumentRepository) {
    const document = await repository.findOne({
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
    try {
      return await this.dataSource.transaction((manager) =>
        this.updateInTransaction(id, updateMaterialDto, manager),
      );
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private async updateInTransaction(
    id: string,
    { expected_version, allocations, ...toUpdate }: UpdateMaterialDto,
    manager: EntityManager,
  ) {
    const documents = manager.getRepository(PurchaseDocument);
    const currentDocument = await this.findOne(id, documents);
    checkVersion(currentDocument.version, expected_version);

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

    if (toUpdate.document_number !== undefined)
      toUpdate.document_number = toUpdate.document_number.trim();
    if (toUpdate.supplier_rut)
      toUpdate.supplier_rut = cleanRut(toUpdate.supplier_rut);

    await this.ensureUniqueDocument(
      toUpdate.supplier_rut === undefined
        ? currentDocument.supplier_rut
        : toUpdate.supplier_rut,
      toUpdate.document_type ?? currentDocument.document_type,
      toUpdate.document_number ?? currentDocument.document_number,
      id,
      documents,
    );

    const resolved =
      allocations !== undefined
        ? await this.resolveAllocations(allocations, manager)
        : undefined;
    const result = await documents.update(
      { id, version: expected_version },
      { ...toUpdate, version: expected_version + 1 },
    );
    checkVersionedWrite(result);

    if (resolved !== undefined) {
      await manager.delete(Material, { purchase_document: { id } });
      await manager.insert(
        Material,
        resolved.map((allocation) => ({
          ...allocation,
          purchase_document: { id },
        })),
      );
    }

    return this.findOne(id, documents);
  }

  async remove(id: string, expectedVersion: number, actor: string) {
    const document = await this.findOne(id);
    checkVersion(document.version, expectedVersion);

    try {
      await this.purchaseDocumentRepository.manager.transaction(
        async (manager) => {
          const result = await manager.delete(PurchaseDocument, {
            id,
            version: expectedVersion,
          });
          checkVersionedWrite(result);
          await retireDocument(
            manager,
            FileFolder.PURCHASES,
            id,
            document.receipt_path,
            actor,
          );
        },
      );
      return {
        message: `Purchase document "${document.document_number}" deleted successfully`,
      };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private async ensureUniqueDocument(
    supplierRut: string | null | undefined,
    documentType: PurchaseDocumentType,
    documentNumber: string,
    currentId?: string,
    repository = this.purchaseDocumentRepository,
  ) {
    if (!documentNumber)
      throw new BadRequestException('Document number is required');
    if (
      documentType === PurchaseDocumentType.INVOICE &&
      !validateChileanRut(supplierRut ?? '')
    ) {
      throw new BadRequestException(
        'A valid supplier_rut is required for INVOICE purchases',
      );
    }
    if (!supplierRut) return;
    const existing = await repository.findOne({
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

  private async resolveAllocations(
    allocations: CreateMaterialAllocationDto[],
    manager: EntityManager,
  ) {
    const projects = await manager.find(Project, {
      select: { id: true },
      where: { id: In(allocations.map((item) => item.project_id)) },
    });
    const ids = new Set(projects.map((project) => project.id));
    return allocations.map(({ project_id, description, net_amount }) => {
      if (!ids.has(project_id.toLowerCase())) {
        throw new NotFoundException(
          `Project with id "${project_id}" not found`,
        );
      }
      return {
        project: { id: project_id },
        description: description.trim(),
        net_amount,
      };
    });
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
    if (error instanceof HttpException) throw error;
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
