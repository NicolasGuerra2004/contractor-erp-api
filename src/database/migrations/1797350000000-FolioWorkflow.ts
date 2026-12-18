import { MigrationInterface, QueryRunner } from 'typeorm';

export class FolioWorkflow1797350000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      ALTER TYPE projects_status_enum ADD VALUE IF NOT EXISTS 'PAID';
      ALTER TABLE projects ADD COLUMN assignee_email varchar(254), ADD COLUMN prepared_by varchar(200), ADD COLUMN markup_bps integer;
      ALTER TABLE project_details ADD COLUMN position integer NOT NULL DEFAULT 0,
        ADD COLUMN heading boolean NOT NULL DEFAULT false;
      UPDATE project_details SET position = item_number;
      ALTER TABLE project_details ALTER COLUMN item_number TYPE varchar(50) USING item_number::text;
      ALTER TABLE invoices ADD COLUMN payment_method varchar(150), ADD COLUMN reference_text varchar(1000);
      CREATE TABLE project_orders (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        number varchar(50) NOT NULL, date date NOT NULL, pdf_path text NOT NULL,
        UNIQUE(project_id, number)
      );
      CREATE INDEX idx_projects_client_contacts ON projects(client_id) WHERE assignee IS NOT NULL;
      CREATE INDEX idx_invoice_due ON invoices(due_date) WHERE status='PENDING' AND sii_number IS NOT NULL;
    `);
  }

  async down(db: QueryRunner) {
    await db.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT FROM project_orders)
          OR EXISTS (SELECT FROM projects WHERE status::text='PAID' OR assignee_email IS NOT NULL OR prepared_by IS NOT NULL OR markup_bps IS NOT NULL)
          OR EXISTS (SELECT FROM invoices WHERE payment_method IS NOT NULL OR reference_text IS NOT NULL)
          OR EXISTS (SELECT FROM project_details WHERE heading OR item_number !~ '^-?[0-9]+$' OR position::text <> item_number)
        THEN RAISE EXCEPTION 'Restore the backup to preserve 0.2.0 data'; END IF;
      END $$;
      DROP INDEX idx_invoice_due;
      DROP INDEX idx_projects_client_contacts;
      DROP TABLE project_orders;
      ALTER TABLE invoices DROP COLUMN payment_method, DROP COLUMN reference_text;
      ALTER TABLE project_details ALTER COLUMN item_number TYPE integer USING item_number::integer,
        DROP COLUMN position, DROP COLUMN heading;
      ALTER TABLE projects DROP COLUMN assignee_email, DROP COLUMN prepared_by, DROP COLUMN markup_bps, ALTER COLUMN status DROP DEFAULT;
      ALTER TYPE projects_status_enum RENAME TO projects_status_v2;
      CREATE TYPE projects_status_enum AS ENUM ('PENDING','COMPLETED','CANCELLED');
      ALTER TABLE projects ALTER COLUMN status TYPE projects_status_enum USING status::text::projects_status_enum,
        ALTER COLUMN status SET DEFAULT 'PENDING';
      DROP TYPE projects_status_v2;
    `);
  }
}
