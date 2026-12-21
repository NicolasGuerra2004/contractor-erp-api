import { MigrationInterface, QueryRunner } from 'typeorm';

export class InvoiceWorkflow1797380000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      DROP INDEX uq_active_invoice_installment;
      CREATE INDEX idx_invoice_installment ON invoices(project_id, installment_number);
      CREATE INDEX idx_invoice_order ON invoices(project_id, purchase_order_number)
        WHERE purchase_order_number IS NOT NULL;
      ALTER TABLE clients ADD COLUMN requires_order boolean NOT NULL DEFAULT false;
      ALTER TABLE projects ADD COLUMN requires_order boolean;
    `);
  }

  async down(db: QueryRunner) {
    await db.query(`
      LOCK TABLE invoices, projects, clients IN SHARE ROW EXCLUSIVE MODE;
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM invoices WHERE status <> 'CANCELLED'
          GROUP BY project_id, installment_number HAVING count(*) > 1) THEN
          RAISE EXCEPTION 'Cannot revert: multiple active invoices share an installment. No invoices removed.';
        END IF;
        IF EXISTS (SELECT 1 FROM clients WHERE requires_order)
           OR EXISTS (SELECT 1 FROM projects WHERE requires_order IS NOT NULL) THEN
          RAISE EXCEPTION 'Cannot revert: preserve client and project order settings first.';
        END IF;
      END $$;
      CREATE UNIQUE INDEX uq_active_invoice_installment ON invoices(project_id, installment_number)
        WHERE status <> 'CANCELLED';
      DROP INDEX idx_invoice_installment, idx_invoice_order;
      ALTER TABLE projects DROP COLUMN requires_order;
      ALTER TABLE clients DROP COLUMN requires_order;
    `);
  }
}
