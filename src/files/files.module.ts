import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DebtsModule } from '../debts/debts.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { MaterialsModule } from '../materials/materials.module';
import { ProjectsModule } from '../projects/projects.module';
import { createDocumentStorage } from './b2-storage';
import { DocumentStorage } from './document-storage';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';

@Module({
  imports: [
    AuthModule,
    ProjectsModule,
    MaterialsModule,
    DebtsModule,
    InvoicesModule,
  ],
  controllers: [FilesController],
  providers: [
    FilesService,
    { provide: DocumentStorage, useFactory: () => createDocumentStorage() },
  ],
})
export class FilesModule {}
