import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ProjectSupportDto } from './project-support.dto';
@Entity('project_supports')
export class ProjectSupport {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') project_id: string;
  @Column('text') kind: ProjectSupportDto['kind'];
  @Column('varchar', { nullable: true, length: 120 }) reference?: string;
  @Column('date', { nullable: true }) date?: string;
  @Column('text') pdf_path: string;
  @Column('uuid') actor_id: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
  @Column('int', { default: 1 }) version: number;
}
