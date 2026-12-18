import { IsIn, Matches } from 'class-validator';

export class AlertPreferenceDto {
  @Matches(/^[a-f0-9]{64}$/)
  occurrence: string;

  @IsIn(['seen', 'hidden', 'active'])
  state: 'seen' | 'hidden' | 'active';
}
