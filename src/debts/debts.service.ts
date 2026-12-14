import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CreateDebtDto } from './dto/create-debt.dto';
import { UpdateDebtDto } from './dto/update-debt.dto';
import { Debt } from './entities/debt.entity';
import { ServiceType } from './enums/service-type.enum';

@Injectable()
export class DebtsService {
  private readonly logger = new Logger('DebtsService');

  constructor(
    @InjectRepository(Debt)
    private readonly debtRepository: Repository<Debt>,
  ) {}

  async create(createDebtDto: CreateDebtDto) {
    if (createDebtDto.service_type !== ServiceType.OTRO) {
      const existingDebt = await this.debtRepository.findOne({
        where: {
          service_type: createDebtDto.service_type,
          period: createDebtDto.period,
        },
      });

      if (existingDebt) {
        throw new BadRequestException(
          `A debt record for "${createDebtDto.service_type}" in period "${createDebtDto.period}" already exists`,
        );
      }
    }

    try {
      const debt = this.debtRepository.create(createDebtDto);
      await this.debtRepository.save(debt);
      return debt;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(
    period?: string,
    isPaid?: boolean,
    serviceType?: ServiceType,
  ) {
    return this.debtRepository.find({
      where: {
        ...(period && { period }),
        ...(isPaid !== undefined && { is_paid: isPaid }),
        ...(serviceType && { service_type: serviceType }),
      },
      order: { due_date: 'ASC' },
    });
  }

  async findPending() {
    return this.debtRepository.find({
      where: { is_paid: false },
      order: { due_date: 'ASC' },
    });
  }

  async findOne(id: string) {
    const debt = await this.debtRepository.findOne({
      where: { id },
    });

    if (!debt) {
      throw new NotFoundException(`Debt with id "${id}" not found`);
    }

    return debt;
  }

  async update(id: string, updateDebtDto: UpdateDebtDto) {
    const currentDebt = await this.findOne(id);

    const nextServiceType =
      updateDebtDto.service_type ?? currentDebt.service_type;
    const nextPeriod = updateDebtDto.period ?? currentDebt.period;

    if (
      nextServiceType !== ServiceType.OTRO &&
      (nextServiceType !== currentDebt.service_type ||
        nextPeriod !== currentDebt.period)
    ) {
      const duplicate = await this.debtRepository.findOne({
        where: {
          service_type: nextServiceType,
          period: nextPeriod,
        },
      });

      if (duplicate && duplicate.id !== id) {
        throw new BadRequestException(
          `A debt record for "${nextServiceType}" in period "${nextPeriod}" already exists`,
        );
      }
    }

    const debt = await this.debtRepository.preload({
      id,
      ...updateDebtDto,
    });

    if (!debt) {
      throw new NotFoundException(`Debt with id "${id}" not found`);
    }

    try {
      await this.debtRepository.save(debt);
      return debt;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async remove(id: string) {
    const debt = await this.findOne(id);

    try {
      await this.debtRepository.remove(debt);
      return {
        message: `Debt "${debt.service_type}" (${debt.period}) deleted successfully`,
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