import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ServiceType } from '../enums/service-type.enum';

export enum Recurrence {
  MONTHLY = 'MONTHLY',
  ONE_TIME = 'ONE_TIME',
}

@Entity('debts')
@Index('uq_debt_monthly_service', { synchronize: false })
@Check('chk_debt_recurrence', "recurrence IN ('MONTHLY','ONE_TIME')")
@Check(
  'chk_debt_payment',
  `(is_paid = (paid_at IS NOT NULL)) AND
  (paid_at IS NULL OR paid_at BETWEEN DATE '0001-01-01' AND DATE '9999-12-31')`,
)
export class Debt {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('varchar', { length: 10, default: Recurrence.MONTHLY })
  recurrence: Recurrence;

  @Column({
    type: 'enum',
    enum: ServiceType,
  })
  service_type: ServiceType;

  @Column('varchar', { length: 100, nullable: true })
  provider?: string | null;

  @Column('varchar', { length: 50, nullable: true })
  account_number?: string | null;

  @Column('varchar', { length: 7 })
  period: string;

  @Column({ type: 'date', utc: true })
  due_date: string;

  @Column({ type: 'date', utc: true, nullable: true })
  paid_at: string | null;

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
