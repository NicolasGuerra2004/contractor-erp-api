import { MigrationInterface, QueryRunner } from 'typeorm';

export class ClosureAdjustmentsAndAdditionalProjects1797370000000
  implements MigrationInterface
{
  async up(db: QueryRunner) {
    await db.query(`
      ALTER TABLE projects
        ADD COLUMN additional_number integer NOT NULL DEFAULT 0,
        ADD COLUMN parent_project_id uuid;
      ALTER TABLE projects
        DROP CONSTRAINT "UQ_85388b5071e007d140b99425032",
        ADD CONSTRAINT uq_projects_sheet_additional
          UNIQUE (sheet, additional_number),
        ADD CONSTRAINT uq_projects_original_reference
          UNIQUE (id, sheet, client_id),
        ADD CONSTRAINT chk_projects_additional_parent
          CHECK (
            (additional_number = 0 AND parent_project_id IS NULL)
            OR (additional_number > 0 AND parent_project_id IS NOT NULL AND parent_project_id <> id)
          ),
        ADD CONSTRAINT fk_projects_parent_reference
          FOREIGN KEY (parent_project_id, sheet, client_id)
          REFERENCES projects (id, sheet, client_id) ON DELETE RESTRICT;
      CREATE TABLE project_closure_adjustments (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        difference integer NOT NULL CHECK (difference BETWEEN -1000 AND 1000 AND difference <> 0),
        reason varchar(500) NOT NULL CHECK (length(btrim(reason)) > 0),
        accepted_at timestamptz NOT NULL DEFAULT now(),
        active boolean NOT NULL DEFAULT true
      );
      CREATE UNIQUE INDEX uq_project_active_closure_adjustment
        ON project_closure_adjustments(project_id) WHERE active;
      CREATE INDEX idx_projects_parent_project
        ON projects(parent_project_id) WHERE parent_project_id IS NOT NULL;
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_api') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE ON project_closure_adjustments TO erp_api';
        END IF;
      END $$;
    `);
  }

  async down(db: QueryRunner) {
    const [row] = await db.query(`
      SELECT
        EXISTS(SELECT 1 FROM project_closure_adjustments) AS has_adjustments,
        EXISTS(SELECT 1 FROM projects WHERE additional_number <> 0 OR parent_project_id IS NOT NULL)
          AS has_additional_projects
    `);
    if (row.has_adjustments || row.has_additional_projects)
      throw new Error(
        'Cannot revert while closure adjustments or additional projects exist.',
      );

    await db.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_api') THEN
          EXECUTE 'REVOKE SELECT, INSERT, UPDATE ON project_closure_adjustments FROM erp_api';
        END IF;
      END $$;
      DROP INDEX idx_projects_parent_project;
      DROP INDEX uq_project_active_closure_adjustment;
      DROP TABLE project_closure_adjustments;
      ALTER TABLE projects
        DROP CONSTRAINT fk_projects_parent_reference,
        DROP CONSTRAINT chk_projects_additional_parent,
        DROP CONSTRAINT uq_projects_original_reference,
        DROP CONSTRAINT uq_projects_sheet_additional,
        DROP COLUMN parent_project_id,
        DROP COLUMN additional_number,
        ADD CONSTRAINT "UQ_85388b5071e007d140b99425032" UNIQUE (sheet);
    `);
  }
}
