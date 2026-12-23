import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  checkVersion,
  checkVersionedWrite,
  versionConflict,
} from '../common/utils/version.util';
import { DocumentStorage } from '../files/document-storage';
import { FileFolder } from '../files/enums/file-folder.enum';
import { fileNamer } from '../files/helpers/file-namer.helper';
import { hasPdfSignature } from '../files/helpers/pdf';
import { Invoice } from '../invoices/entities/invoice.entity';
import { billingProgress, billingRevision } from './billing';
import { commercialPrice, resolveDecision } from './commercial';
import { CommercialDecisionDto } from './dto/commercial-decision.dto';
import { Project } from './entities/project.entity';
import { ProjectStatus } from './enums/projects-status.enum';
import { ProjectsService } from './projects.service';

@Injectable()
export class CommercialService {
  constructor(
    private readonly db: DataSource,
    private readonly projects: ProjectsService,
    private readonly storage: DocumentStorage,
  ) {}

  async history(id: string) {
    await this.projects.findOneSimple(id);
    return this.db.query(
      `
      SELECT project_version, action, original_total::float8, previous_total::float8,
        final_total::float8, (original_total-final_total)::float8 AS discount,
        invoiced_total::float8, billing_revision, reason, agreement_type, confirmed,
        actor_id, (SELECT full_name FROM users WHERE id=actor_id) AS actor_name, recorded_at, pdf_path
      FROM project_commercial_decisions WHERE project_id=$1 ORDER BY project_version DESC`,
      [id],
    );
  }

  private async evaluate(
    manager: EntityManager,
    id: string,
    dto: CommercialDecisionDto,
    lock: boolean,
  ) {
    const project = await this.projects.findOneSimple(
      id,
      manager.getRepository(Project),
      lock,
    );
    checkVersion(project.version, dto.expected_version);
    if (
      project.status === ProjectStatus.PAID ||
      project.status === ProjectStatus.CANCELLED
    )
      throw new ConflictException(
        'Reabre el folio antes de cambiar el acuerdo comercial.',
      );
    const invoices = await manager.findBy(Invoice, { project: { id } });
    if (billingRevision(invoices) !== dto.billing_revision) versionConflict();
    const { invoiced } = billingProgress(project.total_net, invoices);
    const price = commercialPrice(project);
    const final = resolveDecision(project, dto, invoiced);
    return { project, invoiced, price, final };
  }

  async decide(
    id: string,
    dto: CommercialDecisionDto,
    actor: string,
    file?: Express.Multer.File,
  ) {
    const folder = FileFolder.PROJECTS;
    let name: string | undefined;
    if (file) {
      if (file.mimetype !== 'application/pdf' || !hasPdfSignature(file.buffer))
        throw new BadRequestException('Adjunta un PDF válido.');
      // Avoid uploading a rejected proposal. Recheck under lock after storage I/O.
      await this.evaluate(this.db.manager, id, dto, false);
      name = 'agreement-' + fileNamer(file.mimetype);
      await this.storage.put(folder, name, file.buffer, file.mimetype);
    }

    let committing = false;
    try {
      return await this.db.transaction(async (manager) => {
        const projects = manager.getRepository(Project);
        const { project, invoiced, price, final } = await this.evaluate(
          manager,
          id,
          dto,
          true,
        );
        const version = project.version + 1;
        checkVersionedWrite(
          await projects.update(
            { id, version: project.version },
            {
              commercial_action: dto.action === 'REVERT' ? null : dto.action,
              agreed_total: final === price.original_total ? null : final,
              version,
            },
          ),
        );
        await manager.query(
          `
          INSERT INTO project_commercial_decisions
            (project_id, project_version, action, original_total, previous_total, final_total,
            invoiced_total, billing_revision, reason, agreement_type, confirmed, actor_id, pdf_path)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            id,
            version,
            dto.action,
            price.original_total,
            price.final_total,
            final,
            invoiced,
            dto.billing_revision,
            dto.reason.trim(),
            dto.agreement_type ?? null,
            dto.confirmed ?? false,
            actor,
            name ? '/api/v1/files/projects/' + name : null,
          ],
        );
        await manager.query("SELECT advance_cycle($1, 'billing')", [id]);
        const result = await this.projects.findOne(id, projects);
        committing = true;
        return result;
      });
    } catch (error) {
      // A lost commit acknowledgement must never remove a possibly referenced PDF.
      if (name && !committing)
        await this.storage.discardRejected?.(folder, name);
      throw error;
    }
  }
}
