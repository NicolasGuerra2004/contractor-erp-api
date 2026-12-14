import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { UnitType } from '../enums/projects-unity.enum';
import { Project } from './project.entity';

@Entity('project_details')
export class ProjectDetail {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('int')
  item_number: number;

  @Column('text')
  description: string;

  @Column('numeric', {
    precision: 10,
    scale: 2,
    transformer: {
      to: (value: number) => value,
      from: (value: string) => Number(value),
    },
  })
  quantity: number;

  @Column('int')
  unit_price: number;

  @Column('int')
  total: number;

  @Column({
    type: 'enum',
    enum: UnitType,
    default: UnitType.GL,
  })
  unit: UnitType;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @ManyToOne(() => Project, (project) => project.details, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'project_id' })
  project: Project;
}
