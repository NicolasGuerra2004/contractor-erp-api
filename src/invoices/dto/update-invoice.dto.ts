import { IntersectionType, PartialType } from '@nestjs/swagger';
import { ExpectedVersionDto } from '../../common/dto/expected-version.dto';
import { CreateInvoiceDto } from './create-invoice.dto';

export class UpdateInvoiceDto extends IntersectionType(
  ExpectedVersionDto,
  PartialType(CreateInvoiceDto, { skipNullProperties: false }),
) {}
