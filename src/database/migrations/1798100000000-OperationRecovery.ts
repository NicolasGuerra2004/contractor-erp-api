import { MigrationInterface, QueryRunner } from 'typeorm';

export class OperationRecovery1798100000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
    CREATE TABLE creation_receipts (
      actor_id uuid NOT NULL,
      operation text NOT NULL CHECK(operation IN ('projects','invoices')),
      key_hash char(64) NOT NULL,
      content_hash char(64) NOT NULL,
      record_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (actor_id,operation,key_hash)
    );
    CREATE INDEX creation_receipts_age ON creation_receipts(created_at);
    CREATE TABLE project_supports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
      kind text NOT NULL CHECK (kind IN ('HES','CLOSURE_REPORT')),
      reference varchar(120) CHECK(length(btrim(reference))>0),
      date date,
      pdf_path text NOT NULL UNIQUE,
      actor_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      version int NOT NULL DEFAULT 1 CHECK(version > 0)
    );
    CREATE INDEX supports_by_project ON project_supports(project_id,created_at,id);
    ALTER TABLE retired_documents DROP CONSTRAINT retired_documents_folder_check,
      ADD CONSTRAINT retired_documents_folder_check CHECK (folder IN ('projects','invoices','purchases','debts','supports'));
    CREATE TRIGGER revision AFTER INSERT OR UPDATE ON project_supports
      FOR EACH STATEMENT EXECUTE FUNCTION publish_revision();
    DO $$ BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'erp_api') THEN
        GRANT SELECT, INSERT ON creation_receipts TO erp_api;
        GRANT SELECT, INSERT, UPDATE(pdf_path,updated_at,version) ON project_supports TO erp_api;
      END IF;
    END $$;
  `);
  }
  async down(db: QueryRunner) {
    await db.query(`
    LOCK TABLE creation_receipts,project_supports,retired_documents IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS(SELECT FROM creation_receipts) OR EXISTS(SELECT FROM project_supports)
        OR EXISTS(SELECT FROM retired_documents WHERE folder='supports') THEN
        RAISE EXCEPTION 'Preserve recovery receipts and project supports before reverting';
      END IF;
    END $$;
    ALTER TABLE retired_documents DROP CONSTRAINT retired_documents_folder_check,
      ADD CONSTRAINT retired_documents_folder_check CHECK (folder IN ('projects','invoices','purchases','debts'));
    DROP TABLE project_supports, creation_receipts;
  `);
  }
}
