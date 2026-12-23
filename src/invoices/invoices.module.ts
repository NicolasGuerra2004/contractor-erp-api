import { Module } from '@nestjs/common';
import { ReviewController } from '../projects/review.controller';
import { ReviewService } from '../projects/review.service';
import { StorageModule } from '../files/storage.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { ProjectsModule } from '../projects/projects.module';
import { Invoice } from './entities/invoice.entity';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Invoice]),
    ProjectsModule,
    AuthModule,
    StorageModule,
  ],
  controllers: [InvoicesController, ReviewController],
  providers: [InvoicesService, ReviewService],
  exports: [InvoicesService, TypeOrmModule],
})
export class InvoicesModule {}
