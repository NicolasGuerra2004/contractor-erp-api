import { IntersectionType, OmitType, PartialType } from '@nestjs/swagger';
import { ExpectedVersionDto } from '../../common/dto/expected-version.dto';
import { CreateProjectDto } from './create-project.dto';

export class UpdateProjectDto extends IntersectionType(
  ExpectedVersionDto,
  PartialType(OmitType(CreateProjectDto, ['sheet'] as const), {
    skipNullProperties: false,
  }),
) {}
