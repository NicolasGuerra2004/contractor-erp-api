import { MigrationInterface, QueryRunner } from 'typeorm';

export class RetiredDocuments1797400000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE retired_documents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        folder text NOT NULL CHECK (folder IN ('projects','invoices','purchases','debts')),
        source_id uuid NOT NULL,
        object_url text NOT NULL,
        retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        retired_by uuid NOT NULL,
        restored_at timestamptz,
        restored_by uuid,
        CHECK ((restored_at IS NULL) = (restored_by IS NULL))
      );
      CREATE INDEX retired_pending ON retired_documents(retired_at, id) WHERE restored_at IS NULL;
      DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'erp_api') THEN
          GRANT SELECT, INSERT (folder, source_id, object_url, retired_by),
            UPDATE (restored_at, restored_by) ON retired_documents TO erp_api;
        END IF;
      END $$;
    `);
  }

  async down(db: QueryRunner) {
    await db.query(`
      LOCK TABLE retired_documents IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN
        IF EXISTS (SELECT FROM retired_documents) THEN
          RAISE EXCEPTION 'Preserve document recovery history before reverting';
        END IF;
      END $$;
      DROP TABLE retired_documents;
    `);
  }
}
