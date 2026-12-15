import { IntersectionType, PartialType } from '@nestjs/swagger';
import { ExpectedVersionDto } from '../../common/dto/expected-version.dto';
import { CreateMaterialDto } from './create-material.dto';

export class UpdateMaterialDto extends IntersectionType(
  ExpectedVersionDto,
  PartialType(CreateMaterialDto, { skipNullProperties: false }),
) {}
