import { Module } from '@nestjs/common';
import { createDocumentStorage } from './b2-storage';
import { DocumentStorage } from './document-storage';

@Module({
  providers: [
    { provide: DocumentStorage, useFactory: () => createDocumentStorage() },
  ],
  exports: [DocumentStorage],
})
export class StorageModule {}
