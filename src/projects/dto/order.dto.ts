import { IsString, Matches, MaxLength } from 'class-validator';
import { IsCivilDate } from '../../common/decorators/is-civil-date.decorator';

export class OrderDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(50)
  number: string;

  @IsCivilDate()
  date: string;
}
