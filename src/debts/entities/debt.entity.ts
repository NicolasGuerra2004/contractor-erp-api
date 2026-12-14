import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ServiceType } from '../enums/service-type.enum';

@Entity('debts')
export class Debt {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({
    type: 'enum',
    enum: ServiceType,
  })
  service_type: ServiceType;

  @Column('varchar', { length: 100, nullable: true })
  provider?: string;

  @Column('varchar', { length: 50, nullable: true })
  account_number?: string;

  @Column('varchar', { length: 7 })
  period: string;

  @Column('date')
  due_date: Date;

  @Column('date', { nullable: true })
  paid_at?: Date;

  @Column('int')
  amount: number;

  @Column('boolean', { default: false })
  is_paid: boolean;

  @Column('text', { nullable: true })
  description?: string;

  @Column('text', { nullable: true })
  receipt_path?: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}