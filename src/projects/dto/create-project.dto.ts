import { IsCivilDate } from '../../common/decorators/is-civil-date.decorator';
import { PlannedPayment } from '../payment-plan';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  MaxLength,
  Max,
  ArrayMinSize,
  ArrayMaxSize,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaymentModality } from '../enums/projects-payments.enum';
import { ProjectStatus } from '../enums/projects-status.enum';
import { CreateProjectDetailDto } from './create-project-details.dto';

export class CreateProjectDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  requires_order?: boolean;

  @IsUUID()
  client_id: string;

  @IsInt()
  @Max(2147483647)
  @IsPositive()
  sheet: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  additional_number?: number;

  @IsOptional()
  @IsUUID()
  parent_project_id?: string;

  @IsString()
  @IsNotEmpty()
  title: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  work_place?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  assignee?: string;

  @IsOptional() @IsEmail() @MaxLength(254) assignee_email?: string;
  @IsOptional() @IsString() @MaxLength(200) prepared_by?: string;

  @IsOptional() @IsInt() @Min(0) @Max(99999999) markup_bps?: number | null;

  @IsCivilDate()
  date: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(ProjectStatus)
  status?: ProjectStatus;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(PaymentModality)
  payment_modality?: PaymentModality;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => PlannedPayment)
  payment_plan?: PlannedPayment[];

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Max(2147483647)
  @Min(0)
  total_cost?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Max(2147483647)
  @Min(0)
  general_expenses?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Max(2147483647)
  @Min(0)
  utilities?: number;

  @IsInt()
  @Max(2147483647)
  @Min(0)
  total_net: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateProjectDetailDto)
  details?: CreateProjectDetailDto[];
}
