import {
  AfterInsert,
  AfterLoad,
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Project } from '../../projects/entities/project.entity';
import { InvoiceStatus } from '../enums/invoices-status.enum';

@Entity('invoices')
@Check(
  'chk_invoice_draft',
  `(sii_number IS NOT NULL AND sii_number > 0) OR
  (sii_number IS NULL AND status = 'PENDING' AND paid_at IS NULL
    AND credit_note_number IS NULL AND credit_note_date IS NULL AND credit_note_reason IS NULL)`,
)
@Check(
  'chk_invoice_credit_note',
  `("status" = 'CANCELLED' AND "credit_note_number" IS NOT NULL AND "credit_note_date" IS NOT NULL)
   OR ("status" <> 'CANCELLED' AND "credit_note_number" IS NULL AND "credit_note_date" IS NULL AND "credit_note_reason" IS NULL)`,
)
@Index('idx_invoice_installment', ['project', 'installment_number'])
@Index('idx_invoice_order', ['project', 'purchase_order_number'], {
  where: 'purchase_order_number IS NOT NULL',
})
export class Invoice {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('int', { default: 1 })
  version: number;

  @Column('int', { unique: true, nullable: true })
  sii_number?: number;

  is_draft: boolean;

  @AfterLoad()
  @AfterInsert()
  setDraftFlag() {
    this.is_draft = this.sii_number == null;
  }

  @Column('varchar', { length: 50, nullable: true })
  purchase_order_number?: string;

  @Column('varchar', { nullable: true, length: 150 }) payment_method?: string;
  @Column('varchar', { nullable: true, length: 1000 }) reference_text?: string;

  @Column('int', { default: 1 })
  installment_number: number;

  @Column({ type: 'date', utc: true })
  issue_date: Date | string;

  @Column({ type: 'date', utc: true })
  due_date: Date | string;

  @Column({ type: 'date', utc: true, nullable: true })
  paid_at?: Date | string | null;

  @Column('text', { nullable: true })
  pdf_path?: string;

  @Column({
    type: 'enum',
    enum: InvoiceStatus,
    default: InvoiceStatus.PENDING,
  })
  status: InvoiceStatus;

  @Column('int')
  net_amount: number;

  @Column('int')
  iva_amount: number;

  @Column('int')
  total_amount: number;

  @Column('int', { nullable: true })
  credit_note_number?: number;

  @Column({ type: 'date', utc: true, nullable: true })
  credit_note_date?: Date | string;

  @Column('text', { nullable: true })
  credit_note_reason?: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @ManyToOne(() => Project, (project) => project.invoices, {
    nullable: false,
  })
  @JoinColumn({ name: 'project_id' })
  project: Project;
}
