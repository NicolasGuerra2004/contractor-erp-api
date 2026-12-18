import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Project } from './project.entity';

@Entity('project_orders')
@Unique(['project', 'number'])
export class ProjectOrder {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('varchar', { length: 50 }) number: string;
  @Column({ type: 'date', utc: true }) date: string;
  @Column('text') pdf_path: string;

  @ManyToOne(() => Project, (project) => project.orders, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'project_id' })
  project: Project;
}
