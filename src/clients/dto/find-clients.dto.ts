import { IsOptional, IsString } from 'class-validator';
import { PaginationDto } from '../../common/dto/pagination.dto';

export class FindClientsDto extends PaginationDto {
  @IsOptional()
  @IsString()
  search?: string;
}
