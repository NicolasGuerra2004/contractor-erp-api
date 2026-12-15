import { BadRequestException, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ProjectsService } from '../projects/projects.service';
import { PurchaseDocument } from './entities/purchase-document.entity';
import { PurchaseDocumentType } from './enums/purchase-document-type.enum';
import { Material } from './entities/material.entity';
import { MaterialsService } from './materials.service';
import { CreateMaterialDto } from './dto/create-material.dto';

describe('MaterialsService', () => {
  let service: MaterialsService;
  const documents = { findOne: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MaterialsService,
        { provide: getRepositoryToken(PurchaseDocument), useValue: documents },
        { provide: getRepositoryToken(Material), useValue: {} },
        { provide: ProjectsService, useValue: {} },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn((run) =>
              run({ getRepository: () => documents }),
            ),
          },
        },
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

  it('checks the normalized supplier RUT, default document type and trimmed number before saving', async () => {
    documents.findOne.mockResolvedValueOnce({ id: 'other' });
    await expect(
      service.create(
        createDto({ supplier_rut: '12.345.678-5', document_number: ' DOC-1 ' }),
      ),
    ).rejects.toThrow(ConflictException);
    expect(documents.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          supplier_rut: '12345678-5',
          document_type: PurchaseDocumentType.INVOICE,
          document_number: 'DOC-1',
        },
      }),
    );
  });

  it('prevents an update from duplicating another supplier document', async () => {
    documents.findOne
      .mockResolvedValueOnce({
        version: 1,
        supplier_rut: '12345678-5',
        document_type: PurchaseDocumentType.INVOICE,
        net_amount: 100,
        iva_amount: 19,
        total_amount: 119,
        allocations: [{ net_amount: 100 }],
      })
      .mockResolvedValueOnce({ id: 'other' });
    await expect(
      service.update('current', {
        expected_version: 1,
        document_number: 'DOC-2',
      }),
    ).rejects.toThrow(ConflictException);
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
