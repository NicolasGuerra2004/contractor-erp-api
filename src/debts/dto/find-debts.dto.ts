import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional, Matches } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { ServiceType } from '../enums/service-type.enum';

export class FindDebtsDto extends PaginationDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  period?: string;

  @IsOptional()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  isPaid?: boolean;

  @IsOptional()
  @IsEnum(ServiceType)
  serviceType?: ServiceType;
}
