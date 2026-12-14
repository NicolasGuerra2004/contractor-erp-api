import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ClientsService } from '../clients/clients.service';
import { CreateProjectDto } from './dto/create-project.dto';
import { ProjectDetail } from './entities/project-details.entity';
import { Project } from './entities/project.entity';
import { ProjectsService } from './projects.service';

describe('ProjectsService', () => {
  let service: ProjectsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: getRepositoryToken(Project), useValue: {} },
        { provide: getRepositoryToken(ProjectDetail), useValue: {} },
        { provide: ClientsService, useValue: {} },
        { provide: DataSource, useValue: {} },
      ],
    }).compile();

    service = module.get(ProjectsService);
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
