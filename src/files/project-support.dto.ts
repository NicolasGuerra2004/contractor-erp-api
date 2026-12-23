import {
  IsIn,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { IsCivilDate } from '../common/decorators/is-civil-date.decorator';

export class ProjectSupportDto {
  @IsIn(['HES', 'CLOSURE_REPORT'])
  kind: 'HES' | 'CLOSURE_REPORT';

  @ValidateIf((_, v) => v !== undefined)
  @IsString()
  @Matches(/\S/)
  @MaxLength(120)
  reference?: string;

  @ValidateIf((_, v) => v !== undefined)
  @IsCivilDate()
  date?: string;
}
