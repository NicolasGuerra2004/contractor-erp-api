import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ProjectsService } from '../projects/projects.service';
import { PurchaseDocument } from './entities/purchase-document.entity';
import { Material } from './entities/material.entity';
import { MaterialsService } from './materials.service';
import { CreateMaterialDto } from './dto/create-material.dto';

describe('MaterialsService', () => {
  let service: MaterialsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MaterialsService,
        { provide: getRepositoryToken(PurchaseDocument), useValue: {} },
        { provide: getRepositoryToken(Material), useValue: {} },
        { provide: ProjectsService, useValue: {} },
        { provide: DataSource, useValue: {} },
      ],
    }).compile();

    service = module.get(MaterialsService);
  });

  const createDto = (
    overrides: Partial<CreateMaterialDto> = {},
  ): CreateMaterialDto => ({
    document_number: 'DOC-1',
    purchase_date: new Date('2025-01-01'),
    net_amount: 100,
    iva_amount: 19,
    total_amount: 119,
    allocations: [
      {
        project_id: 'project-id',
        description: 'Materials',
        net_amount: 100,
      },
    ],
    ...overrides,
  });

  it('rejects a document total that differs from net amount plus IVA', async () => {
    await expect(
      service.create(createDto({ total_amount: 120 })),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects allocations whose net amounts do not match the document net amount', async () => {
    await expect(
      service.create(
        createDto({
          allocations: [
            {
              project_id: 'project-id',
              description: 'Materials',
              net_amount: 90,
            },
          ],
        }),
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
