import { MigrationInterface, QueryRunner } from 'typeorm';

export class CommercialDecisions1798000000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      ALTER TABLE projects
        ADD COLUMN agreed_total bigint,
        ADD COLUMN commercial_action text CHECK (commercial_action IN ('DISCOUNT','COLLECT_LATER','REVIEW')),
        ADD CONSTRAINT chk_commercial_price CHECK (
          (agreed_total IS NULL AND commercial_action IS DISTINCT FROM 'DISCOUNT')
          OR (agreed_total IS NOT NULL AND commercial_action IS NOT NULL
              AND agreed_total > 0 AND agreed_total < round(total_net * 1.19))
        );

      CREATE TABLE project_commercial_decisions (
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        project_version integer NOT NULL,
        PRIMARY KEY (project_id, project_version),
        action text NOT NULL CHECK (action IN ('DISCOUNT','COLLECT_LATER','REVIEW','REVERT')),
        original_total bigint NOT NULL,
        previous_total bigint NOT NULL,
        final_total bigint NOT NULL CHECK (final_total > 0 AND final_total <= original_total),
        invoiced_total bigint NOT NULL,
        billing_revision text NOT NULL,
        reason varchar(500) NOT NULL CHECK (length(btrim(reason)) > 0),
        agreement_type text CHECK (agreement_type IN ('VERBAL','WRITTEN','OTHER')),
        confirmed boolean NOT NULL,
        actor_id uuid NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        pdf_path text,
        CHECK (CASE action
          WHEN 'DISCOUNT' THEN confirmed AND agreement_type IS NOT NULL
            AND final_total < original_total AND final_total >= invoiced_total
          WHEN 'REVERT' THEN confirmed AND agreement_type IS NULL AND final_total = original_total
          ELSE agreement_type IS NULL AND final_total = previous_total END)
      );
      CREATE UNIQUE INDEX commercial_pdf ON project_commercial_decisions(pdf_path) WHERE pdf_path IS NOT NULL;
      DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'erp_api') THEN
          GRANT SELECT, INSERT ON project_commercial_decisions TO erp_api;
        END IF;
      END $$;
    `);
  }

  async down(db: QueryRunner) {
    await db.query(`
      LOCK TABLE projects, project_commercial_decisions IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN
        IF EXISTS (SELECT FROM project_commercial_decisions)
          OR EXISTS (SELECT FROM projects WHERE commercial_action IS NOT NULL) THEN
          RAISE EXCEPTION 'Preserve commercial decisions and evidence before reverting';
        END IF;
      END $$;
      DROP TABLE project_commercial_decisions;
      ALTER TABLE projects DROP COLUMN agreed_total, DROP COLUMN commercial_action;
    `);
  }
}
