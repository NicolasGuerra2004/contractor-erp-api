import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Project } from '../../projects/entities/project.entity';
import { invoice_status } from '../enums/invoices-status.enum';

@Entity('invoices')
export class Invoice {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('int', { unique: true, nullable: true })
  sii_number?: number;

  @Column('int', { default: 1 })
  installment_number: number;

  @Column('date')
  issue_date: Date;

  @Column({
    type: 'enum',
    enum: invoice_status,
    default: invoice_status.PENDING,
  })
  status: invoice_status;

  @Column('int')
  net_amount: number;

  @Column('int')
  iva_amount: number;

  @Column('int')
  total_amount: number;

  @Column('int', { nullable: true })
  credit_note_number?: number;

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