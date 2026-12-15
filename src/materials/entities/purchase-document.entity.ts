import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { PurchaseDocumentType } from '../enums/purchase-document-type.enum';
import { Material } from './material.entity';

@Entity('purchase_documents')
@Index(
  'uq_purchase_document_supplier',
  ['supplier_rut', 'document_type', 'document_number'],
  {
    unique: true,
    where: '"supplier_rut" IS NOT NULL',
  },
)
export class PurchaseDocument {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('int', { default: 1 })
  version: number;

  @Column({
    type: 'enum',
    enum: PurchaseDocumentType,
    default: PurchaseDocumentType.INVOICE,
  })
  document_type: PurchaseDocumentType;

  @Column('varchar', { length: 30 })
  document_number: string;

  @Column('varchar', { length: 100, nullable: true })
  supplier?: string;

  @Column('varchar', { length: 15, nullable: true })
  supplier_rut?: string;

  @Column({ type: 'date', utc: true })
  purchase_date: Date | string;

  @Column('int')
  net_amount: number;

  @Column('int')
  iva_amount: number;

  @Column('int')
  total_amount: number;

  @Column('text', { nullable: true })
  receipt_path?: string;

  @Column('text', { nullable: true })
  notes?: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @OneToMany(() => Material, (material) => material.purchase_document, {
    cascade: true,
  })
  allocations: Material[];
}
