import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Post,
} from '@nestjs/common';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { Auth } from '../auth/decorators/auth.decorator';
import { DistributionDto, ReviewDto } from './dto/review.dto';
import { ReviewService } from './review.service';

@Controller()
@Auth()
export class ReviewController {
  constructor(private readonly service: ReviewService) {}
  @Post('projects/review')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  review(
    @Body() dto: ReviewDto,
    @GetUser('id') actor: string,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.service.review(dto, actor, key);
  }

  @Post('invoices/validate-distribution')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  distribution(@Body() dto: DistributionDto) {
    return this.service.distribution(dto);
  }
}
