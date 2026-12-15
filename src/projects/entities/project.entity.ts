import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Client } from '../../clients/entities/client.entity';
import { Invoice } from '../../invoices/entities/invoice.entity';
import { Material } from '../../materials/entities/material.entity';
import { PaymentModality } from '../enums/projects-payments.enum';
import { ProjectStatus } from '../enums/projects-status.enum';
import { ProjectDetail } from './project-details.entity';

@Entity('projects')
export class Project {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('int', { default: 1 })
  version: number;

  @Column('int', { unique: true })
  sheet: number;

  @Column('varchar')
  title: string;

  @Column('varchar', { nullable: true })
  work_place?: string;

  @Column('varchar', { nullable: true })
  assignee?: string;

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

  @Column('int', { default: 0 })
  total_cost: number;

  @Column('int', { default: 0 })
  general_expenses: number;

  @Column('int', { default: 0 })
  utilities: number;

  @Column('int', { default: 0 })
  total_net: number;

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
}
