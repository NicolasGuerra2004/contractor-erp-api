import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, QueryFailedError, Repository } from 'typeorm';
import { PaginationDto } from '../common/dto/pagination.dto';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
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
    const normalizedAccount = createDebtDto.account_number?.trim() || undefined;

    if (createDebtDto.service_type !== ServiceType.OTRO) {
      const existingDebt = await this.debtRepository.findOne({
        where: {
          service_type: createDebtDto.service_type,
          period: createDebtDto.period,
          account_number: normalizedAccount ?? IsNull(),
        },
      });

      if (existingDebt) {
        throw new ConflictException(
          `A debt record for "${createDebtDto.service_type}" in period "${createDebtDto.period}" already exists for this account`,
        );
      }
    }

    const resolvedPaidAt =
      createDebtDto.is_paid === true
        ? (createDebtDto.paid_at ?? new Date())
        : createDebtDto.paid_at;

    try {
      const debt = this.debtRepository.create({
        ...createDebtDto,
        account_number: normalizedAccount,
        paid_at: resolvedPaidAt,
      });

      await this.debtRepository.save(debt);
      return debt;
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(
    paginationDto: PaginationDto,
    period?: string,
    isPaid?: boolean,
    serviceType?: ServiceType,
  ): Promise<PaginatedResponse<Debt>> {
    const { limit = 20, offset = 0 } = paginationDto;

    const [data, total] = await this.debtRepository.findAndCount({
      where: {
        ...(period && { period }),
        ...(isPaid !== undefined && { is_paid: isPaid }),
        ...(serviceType && { service_type: serviceType }),
      },
      take: limit,
      skip: offset,
      order: { due_date: 'ASC' },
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
    const nextAccount =
      updateDebtDto.account_number !== undefined
        ? updateDebtDto.account_number.trim() || undefined
        : currentDebt.account_number;

    if (
      nextServiceType !== ServiceType.OTRO &&
      (nextServiceType !== currentDebt.service_type ||
        nextPeriod !== currentDebt.period ||
        nextAccount !== currentDebt.account_number)
    ) {
      const duplicate = await this.debtRepository.findOne({
        where: {
          service_type: nextServiceType,
          period: nextPeriod,
          account_number: nextAccount ?? IsNull(),
        },
      });

      if (duplicate && duplicate.id !== id) {
        throw new ConflictException(
          `A debt record for "${nextServiceType}" in period "${nextPeriod}" already exists for this account`,
        );
      }
    }

    const nextIsPaid = updateDebtDto.is_paid ?? currentDebt.is_paid;
    const resolvedPaidAt =
      nextIsPaid === true
        ? (updateDebtDto.paid_at ?? currentDebt.paid_at ?? new Date())
        : updateDebtDto.paid_at;

    const debt = await this.debtRepository.preload({
      id,
      ...updateDebtDto,
      account_number: nextAccount,
      ...(resolvedPaidAt !== undefined && { paid_at: resolvedPaidAt }),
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

  private handleDBExceptions(error: unknown): never {
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string };

      if (driverError?.code === '23505') {
        throw new ConflictException('Duplicate debt record');
      }
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}