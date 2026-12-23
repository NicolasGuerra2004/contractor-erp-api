import type { PlannedPayment } from '../payment-plan';
import { ProjectOrder } from './project-order.entity';
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  AfterLoad,
} from 'typeorm';
import { Client } from '../../clients/entities/client.entity';
import { Invoice } from '../../invoices/entities/invoice.entity';
import { Material } from '../../materials/entities/material.entity';
import { PaymentModality } from '../enums/projects-payments.enum';
import { ProjectStatus } from '../enums/projects-status.enum';
import { ProjectDetail } from './project-details.entity';
import { ProjectClosureAdjustment } from './project-closure-adjustment.entity';

@Entity('projects')
export class Project {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('boolean', { nullable: true })
  requires_order: boolean | null;

  @Column('int', { default: 1 })
  version: number;

  @Column('int')
  sheet: number;

  @Column('int', { default: 0 })
  additional_number: number;

  @ManyToOne(() => Project, (project) => project.related_projects, {
    nullable: true,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'parent_project_id' })
  parent_project?: Project | null;

  @OneToMany(() => Project, (project) => project.parent_project)
  related_projects: Project[];

  commercial_sheet: string;

  @Column('varchar')
  title: string;

  @Column('varchar', { nullable: true })
  work_place?: string;

  @Column('varchar', { nullable: true })
  assignee?: string;

  @Column('varchar', { nullable: true, length: 254 }) assignee_email?: string;
  @Column('varchar', { nullable: true, length: 200 }) prepared_by?: string;

  @OneToMany(() => ProjectOrder, (order) => order.project)
  orders: ProjectOrder[];

  @Column({ type: 'date', utc: true })
  date: string;

  @Column({
    type: 'enum',
    enum: ProjectStatus,
    default: ProjectStatus.PENDING,
  })
  status: ProjectStatus;

  @Column({
    type: 'enum',
    enum: PaymentModality,
    default: PaymentModality.SINGLE_PAYMENT,
  })
  payment_modality: PaymentModality;

  // Position + 1 is the existing invoice installment_number.
  @Column('jsonb', { nullable: true })
  payment_plan?: PlannedPayment[] | null;

  // Null preserves a fixed amount, including the historical expense/profit split.
  @Column('int', { nullable: true }) markup_bps?: number | null;

  @Column('int', { default: 0 })
  total_cost: number;

  @Column('int', { default: 0 })
  general_expenses: number;

  @Column('int', { default: 0 })
  utilities: number;

  @Column('int', { default: 0 })
  total_net: number;

  // The gross amount including VAT can exceed PostgreSQL int4.
  @Column('bigint', {
    nullable: true,
    transformer: {
      to: (amount: number | null) => amount,
      from: (amount: string | null) =>
        amount === null ? null : Number(amount),
    },
  })
  agreed_total?: number | null;

  @Column('text', { nullable: true })
  commercial_action?: 'DISCOUNT' | 'COLLECT_LATER' | 'REVIEW' | null;

  @Column('text', { nullable: true })
  pdf_path?: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @ManyToOne(() => Client, (client) => client.projects, {
    nullable: false,
  })
  @JoinColumn({ name: 'client_id' })
  client: Client;

  @OneToMany(() => ProjectDetail, (detail) => detail.project, {
    cascade: true,
  })
  details?: ProjectDetail[];

  @OneToMany(() => Material, (material) => material.project)
  materials: Material[];

  @OneToMany(() => Invoice, (invoice) => invoice.project)
  invoices: Invoice[];

  @OneToMany(() => ProjectClosureAdjustment, (adjustment) => adjustment.project)
  closure_adjustments: ProjectClosureAdjustment[];

  active_closure_adjustment?: ProjectClosureAdjustment | null;

  @AfterLoad()
  setCommercialSheet() {
    this.commercial_sheet =
      this.additional_number > 0
        ? `${this.sheet}-${this.additional_number}`
        : String(this.sheet);
  }
}
