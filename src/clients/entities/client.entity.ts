import {
  Column,
  CreateDateColumn,
  Entity,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Project } from '../../projects/entities/project.entity';

@Entity('clients')
export class Client {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('varchar', {
    length: 12,
    unique: true,
  })
  rut: string;

  @Column('boolean', { default: false })
  requires_order: boolean;

  @Column('text')
  name: string;

  @Column('text', { nullable: true })
  email?: string;

  @Column('varchar', { length: 20, nullable: true })
  phone?: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @OneToMany(() => Project, (project) => project.client)
  projects: Project[];
}
