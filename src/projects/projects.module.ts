import { StorageModule } from '../files/storage.module';
import { ProjectOrder } from './entities/project-order.entity';
import { ProjectClosureAdjustment } from './entities/project-closure-adjustment.entity';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { ClientsModule } from '../clients/clients.module';
import { ProjectDetail } from './entities/project-details.entity';
import { Project } from './entities/project.entity';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { CommercialService } from './commercial.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Project,
      ProjectDetail,
      ProjectOrder,
      ProjectClosureAdjustment,
    ]),
    ClientsModule,
    StorageModule,
    AuthModule,
  ],
  controllers: [ProjectsController],
  providers: [ProjectsService, CommercialService],
  exports: [ProjectsService, TypeOrmModule],
})
export class ProjectsModule {}
