import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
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

  @Column('varchar', { length: 7 })
  period: string;

  @Column('date')
  due_date: Date;

  @Column('int')
  amount: number;

  @Column('boolean', { default: false })
  is_paid: boolean;

  @Column('text', { nullable: true })
  description?: string;

  @Column('text', { nullable: true })
  receipt_path?: string;

  @CreateDateColumn()
  created_at: Date;
}