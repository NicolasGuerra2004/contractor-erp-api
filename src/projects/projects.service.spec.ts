import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ClientsService } from '../clients/clients.service';
import { CreateProjectDto } from './dto/create-project.dto';
import { ProjectDetail } from './entities/project-details.entity';
import { Project } from './entities/project.entity';
import { PaymentModality } from './enums/projects-payments.enum';
import { ProjectsService } from './projects.service';

describe('ProjectsService', () => {
  let service: ProjectsService;
  const projects = {
    findOne: jest.fn(),
    create: jest.fn((data) => data),
    save: jest.fn(),
  };
  const invoices = { existsBy: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: getRepositoryToken(Project), useValue: projects },
        {
          provide: getRepositoryToken(ProjectDetail),
          useValue: { create: jest.fn((data) => data) },
        },
        { provide: ClientsService, useValue: { findOneById: jest.fn() } },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn((run) =>
              run({
                getRepository: (entity: unknown) =>
                  entity === Project ? projects : invoices,
              }),
            ),
          },
        },
      ],
    }).compile();

    service = module.get(ProjectsService);
  });

  const detail = {
    item_number: 1,
    description: 'Work',
    quantity: 1.25,
    unit_price: 10,
    total: 13,
  };
  const project = {
    client_id: 'client',
    sheet: 1,
    title: 'Project',
    date: new Date('2025-01-01'),
    total_net: 13,
  };

  it('accepts fractional quantities and rounds the line amount to whole pesos', async () => {
    const result = await service.create({ ...project, details: [detail] });
    expect(result.details).toEqual([detail]);
  });

  it('rejects duplicate item numbers on creation and update', async () => {
    const details = [detail, detail];
    await expect(service.create({ ...project, details })).rejects.toThrow(
      BadRequestException,
    );
    projects.findOne.mockResolvedValue({ version: 1 });
    await expect(
      service.update('id', { details, expected_version: 1 }),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    { client_id: 'another' },
    { payment_modality: PaymentModality.INSTALLMENTS },
  ])('locks billing fields when invoices are active', async (change) => {
    projects.findOne.mockResolvedValue({
      ...project,
      version: 1,
      client: { id: 'client' },
      payment_modality: PaymentModality.SINGLE_PAYMENT,
    });
    invoices.existsBy.mockResolvedValue(true);
    await expect(
      service.update('id', { ...change, expected_version: 1 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects project details whose total differs from quantity times unit price', async () => {
    const dto: CreateProjectDto = {
      client_id: 'client-id',
      sheet: 1,
      title: 'Project',
      date: new Date('2025-01-01'),
      total_net: 10,
      details: [
        {
          item_number: 1,
          description: 'Work',
          quantity: 2,
          unit_price: 3,
          total: 5,
        },
      ],
    };

    await expect(service.create(dto)).rejects.toThrow(BadRequestException);
  });

  it('rejects project totals that do not match their breakdown', async () => {
    const dto: CreateProjectDto = {
      client_id: 'client-id',
      sheet: 1,
      title: 'Project',
      date: new Date('2025-01-01'),
      total_cost: 100,
      general_expenses: 20,
      utilities: 30,
      total_net: 149,
    };

    await expect(service.create(dto)).rejects.toThrow(BadRequestException);
  });
});
