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
    AuthModule,
    StorageModule,
    ProjectsModule,
    MaterialsModule,
    DebtsModule,
    InvoicesModule,
  ],
  controllers: [FilesController],
  providers: [FilesService],
})
export class FilesModule {}
