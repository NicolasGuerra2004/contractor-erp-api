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
import { ILike, QueryFailedError, Repository } from 'typeorm';
import { PaginationDto } from '../common/dto/pagination.dto';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { cleanRut } from '../common/utils/rut.util';
import { CreateClientDto } from './dto/create-client.dto';
import { UpdateClientDto } from './dto/update-client.dto';
import { Client } from './entities/client.entity';

@Injectable()
export class ClientsService {
  private readonly logger = new Logger('ClientsService');

  constructor(
    @InjectRepository(Client)
    private readonly clientRepository: Repository<Client>,
  ) {}

  async create(createClientDto: CreateClientDto) {
    try {
      const client = this.clientRepository.create({
        ...createClientDto,
        rut: cleanRut(createClientDto.rut),
      });

      await this.clientRepository.save(client);
      return client;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(
    paginationDto: PaginationDto,
    search?: string,
  ): Promise<PaginatedResponse<Client>> {
    const { limit = 20, offset = 0 } = paginationDto;
    const trimmedSearch = search?.trim();

    const [data, total] = await this.clientRepository.findAndCount({
      where: trimmedSearch
        ? [
            { name: ILike(`%${trimmedSearch}%`) },
            { rut: ILike(`%${cleanRut(trimmedSearch)}%`) },
          ]
        : {},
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

  async findOneById(id: string): Promise<Client> {
    const client = await this.clientRepository.findOneBy({ id });

    if (!client) {
      throw new NotFoundException(`Client with id "${id}" not found`);
    }

    return client;
  }

  async findOne(term: string) {
    const client = isUUID(term)
      ? await this.clientRepository.findOne({
          where: { id: term },
          relations: { projects: true },
        })
      : await this.clientRepository.findOne({
          where: { rut: cleanRut(term) },
          relations: { projects: true },
        });

    if (!client) {
      throw new NotFoundException(`Client with identifier "${term}" not found`);
    }

    return client;
  }

  async update(id: string, updateClientDto: UpdateClientDto) {
    const client = await this.clientRepository.preload({
      id,
      ...updateClientDto,
      ...(updateClientDto.rut && {
        rut: cleanRut(updateClientDto.rut),
      }),
    });

    if (!client) {
      throw new NotFoundException(`Client with id "${id}" not found`);
    }

    try {
      await this.clientRepository.save(client);
      return client;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async remove(id: string) {
    const client = await this.findOneById(id);

    try {
      await this.clientRepository.remove(client);
      return { message: `Client "${client.name}" deleted successfully` };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private handleDBExceptions(error: unknown): never {
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string };

      if (driverError?.code === '23505') {
        throw new ConflictException(
          'A client with that RUT already exists',
        );
      }

      if (driverError?.code === '23503') {
        throw new BadRequestException(
          'Cannot delete client because it has associated projects',
        );
      }
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}