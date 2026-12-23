import { TypeOrmModule } from '@nestjs/typeorm';
import { ProjectSupport } from './project-support.entity';
import { DocumentRecoveryController } from './document-recovery.controller';
import { DocumentRecoveryService } from './document-recovery.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DebtsModule } from '../debts/debts.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { MaterialsModule } from '../materials/materials.module';
import { ProjectsModule } from '../projects/projects.module';
import { StorageModule } from './storage.module';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([ProjectSupport]),
    AuthModule,
    StorageModule,
    ProjectsModule,
    MaterialsModule,
    DebtsModule,
    InvoicesModule,
  ],
  controllers: [FilesController, DocumentRecoveryController],
  providers: [FilesService, DocumentRecoveryService],
})
export class FilesModule {}
