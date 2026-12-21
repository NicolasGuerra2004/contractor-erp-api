import { retireDocument } from '../files/retire-document';
import { FileFolder } from '../files/enums/file-folder.enum';
import { checkVersion } from '../common/utils/version.util';
import {
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { getChileTodayString } from '../common/utils/date.util';
import { CreateDebtDto } from './dto/create-debt.dto';
import { FindDebtsDto } from './dto/find-debts.dto';
import { UpdateDebtDto } from './dto/update-debt.dto';
import { Debt, Recurrence } from './entities/debt.entity';
import { ServiceType } from './enums/service-type.enum';

function normalize(value?: string | null) {
  return value?.replace(/\s+/g, ' ').trim() || null;
}

const duplicateMessage =
  'A debt already exists for this service, period, provider and account';

@Injectable()
export class DebtsService {
  private readonly logger = new Logger('DebtsService');

  constructor(
    @InjectRepository(Debt)
    private readonly debtRepository: Repository<Debt>,
  ) {}

  async create({ account_number, provider, ...dto }: CreateDebtDto) {
    const debt = this.debtRepository.create({
      ...dto,
      account_number: normalize(account_number),
      provider: normalize(provider),
      is_paid: dto.is_paid ?? false,
      paid_at: dto.is_paid ? (dto.paid_at ?? getChileTodayString()) : null,
    });
    await this.ensureUnique(this.debtRepository, debt);
    try {
      return await this.debtRepository.save(debt);
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  async findAll(query: FindDebtsDto): Promise<PaginatedResponse<Debt>> {
    const { limit = 20, offset = 0, period, isPaid, serviceType } = query;

    const [data, total] = await this.debtRepository.findAndCount({
      where: {
        ...(period && { period }),
        ...(isPaid !== undefined && { is_paid: isPaid }),
        ...(serviceType && { service_type: serviceType }),
      },
      take: limit,
      skip: offset,
      order: { due_date: 'ASC', id: 'ASC' },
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
      order: { due_date: 'ASC', id: 'ASC' },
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

  async update(id: string, dto: UpdateDebtDto) {
    try {
      return await this.debtRepository.manager.transaction(async (manager) => {
        const repository = manager.getRepository(Debt);
        const debt = await repository.findOne({
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!debt)
          throw new NotFoundException(`Debt with id "${id}" not found`);

        const {
          provider,
          account_number,
          paid_at,
          expected_updated_at,
          ...changes
        } = dto;
        if (expected_updated_at)
          checkVersion(
            debt.updated_at.getTime(),
            Date.parse(expected_updated_at),
          );
        const previousPayment = debt.is_paid ? debt.paid_at : null;
        repository.merge(debt, changes);
        if (provider !== undefined) debt.provider = normalize(provider);
        if (account_number !== undefined)
          debt.account_number = normalize(account_number);
        debt.paid_at = debt.is_paid
          ? (paid_at ?? previousPayment ?? getChileTodayString())
          : null;
        await this.ensureUnique(repository, debt);
        return repository.save(debt);
      });
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private async ensureUnique(repository: Repository<Debt>, debt: Debt) {
    if (
      debt.recurrence === Recurrence.ONE_TIME ||
      debt.service_type === ServiceType.OTRO
    )
      return;

    // Match the expression index even for rows stored before normalization.
    const query = repository
      .createQueryBuilder('d')
      .where(
        'd.service_type = :service AND d.period = :period AND d.recurrence = :recurrence',
        {
          recurrence: Recurrence.MONTHLY,
          service: debt.service_type,
          period: debt.period,
        },
      )
      .andWhere(
        `lower(nullif(btrim(regexp_replace(d.provider, '[[:space:]]+', ' ', 'g')), ''))
        IS NOT DISTINCT FROM lower(:provider)`,
        { provider: normalize(debt.provider) },
      )
      .andWhere(
        `nullif(btrim(regexp_replace(d.account_number, '[[:space:]]+', ' ', 'g')), '')
        IS NOT DISTINCT FROM :account`,
        { account: normalize(debt.account_number) },
      );
    if (debt.id) query.andWhere('d.id <> :id', { id: debt.id });
    if (await query.getExists()) throw new ConflictException(duplicateMessage);
  }

  async remove(id: string, actor: string) {
    const debt = await this.findOne(id);

    try {
      await this.debtRepository.manager.transaction(async (manager) => {
        const current = await manager.findOne(Debt, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!current) throw new NotFoundException('Debt not found');
        await manager.remove(current);
        await retireDocument(
          manager,
          FileFolder.DEBTS,
          id,
          current.receipt_path,
          actor,
        );
      });
      return {
        message: `Debt "${debt.service_type}" (${debt.period}) deleted successfully`,
      };
    } catch (error) {
      this.handleDBExceptions(error);
    }
  }

  private handleDBExceptions(error: unknown): never {
    if (error instanceof HttpException) throw error;
    if (error instanceof QueryFailedError) {
      const driverError = error.driverError as { code?: string };

      if (driverError?.code === '23505') {
        throw new ConflictException(duplicateMessage);
      }
    }

    this.logger.error(error);
    throw new InternalServerErrorException(
      'Unexpected error, check server logs',
    );
  }
}
