import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { Repository } from 'typeorm';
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
        rut: createClientDto.rut.trim().toUpperCase(),
      });

      await this.clientRepository.save(client);
      return client;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll() {
    return this.clientRepository.find({
      order: { created_at: 'DESC' },
    });
  }

  async findOne(term: string) {
    let client: Client | null;

    if (isUUID(term)) {
      client = await this.clientRepository.findOne({
        where: { id: term },
        relations: { projects: true },
      });
    } else {
      client = await this.clientRepository.findOne({
        where: { rut: term.trim().toUpperCase() },
        relations: { projects: true },
      });
    }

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
        rut: updateClientDto.rut.trim().toUpperCase(),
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
    const client = await this.findOne(id);

    try {
      await this.clientRepository.remove(client);
      return { message: `Client "${client.name}" deleted successfully` };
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
        'Cannot delete client because it has associated projects',
      );
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}