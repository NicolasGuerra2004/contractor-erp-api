import {
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Column,
} from 'typeorm';
import { Project } from './project.entity';

@Entity('project_closure_adjustments')
export class ProjectClosureAdjustment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Project, (project) => project.closure_adjustments, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @Column('int')
  difference: number;

  @Column('varchar', { length: 500 })
  reason: string;

  @CreateDateColumn({ type: 'timestamptz' })
  accepted_at: Date;

  @Column('boolean', { default: true })
  active: boolean;
}
