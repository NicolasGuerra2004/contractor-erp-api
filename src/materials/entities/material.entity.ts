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

@Entity('materials')
export class Material {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('text', { unique: true })
  receipt_number: string;

  @Column('text', { nullable: true })
  supplier?: string;

  @Column('text')
  description: string;

  @Column('date')
  purchase_date: Date;

  @Column('int')
  net_amount: number;

  @Column('int')
  iva_amount: number;

  @Column('int')
  total_amount: number;

  @Column('text', { nullable: true })
  receipt_path?: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @ManyToOne(() => Project, (project) => project.materials, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'project_id' })
  project: Project;
}