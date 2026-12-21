import { checkVersion } from '../common/utils/version.util';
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
import { isUUID } from 'class-validator';
import { ILike, QueryFailedError, Raw, Repository } from 'typeorm';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { cleanRut } from '../common/utils/rut.util';
import { CreateClientDto } from './dto/create-client.dto';
import { FindClientsDto } from './dto/find-clients.dto';
import { UpdateClientDto } from './dto/update-client.dto';
import { Client } from './entities/client.entity';

@Injectable()
export class ClientsService {
  private readonly logger = new Logger('ClientsService');

  constructor(
    @InjectRepository(Client)
    private readonly clientRepository: Repository<Client>,
  ) {}

  async create({ rut, ...fields }: CreateClientDto) {
    try {
      const client = this.clientRepository.create({
        ...fields,
        rut: cleanRut(rut),
      });

      await this.clientRepository.save(client);
      return client;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(query: FindClientsDto): Promise<PaginatedResponse<Client>> {
    const { limit = 20, offset = 0, search } = query;
    const trimmedSearch = search?.trim() ?? '';
    const name = trimmedSearch.replace(/[\\%_]/g, '\\$&');
    const rut = /^[\d.kK\s-]+$/.test(trimmedSearch)
      ? trimmedSearch.replace(/[^\dkK]/g, '').toUpperCase()
      : '';

    const [data, total] = await this.clientRepository.findAndCount({
      where: trimmedSearch
        ? [
            { name: ILike(`%${name}%`) },
            ...(rut
              ? [
                  {
                    rut: Raw(
                      (alias) =>
                        `replace(replace(${alias}, '-', ''), '.', '') ILIKE :rut`,
                      { rut: `%${rut}%` },
                    ),
                  },
                ]
              : []),
          ]
        : {},
      take: limit,
      skip: offset,
      order: { created_at: 'DESC', id: 'ASC' },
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

  async findOneById(
    id: string,
    repository = this.clientRepository,
  ): Promise<Client> {
    const client = await repository.findOneBy({ id });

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

  async update(
    id: string,
    { rut, expected_updated_at, ...fields }: UpdateClientDto,
  ) {
    try {
      return await this.clientRepository.manager.transaction(
        async (manager) => {
          const repository = manager.getRepository(Client);
          const client = await repository.findOne({
            where: { id },
            lock: { mode: 'pessimistic_write' },
          });
          if (!client)
            throw new NotFoundException(`Client with id "${id}" not found`);
          if (expected_updated_at)
            checkVersion(
              client.updated_at.getTime(),
              Date.parse(expected_updated_at),
            );
          repository.merge(client, {
            ...fields,
            ...(rut && { rut: cleanRut(rut) }),
          });
          return repository.save(client);
        },
      );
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
    if (error instanceof HttpException) throw error;
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string };

      if (driverError?.code === '23505') {
        throw new ConflictException('A client with that RUT already exists');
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
