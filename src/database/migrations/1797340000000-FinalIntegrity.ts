import { MigrationInterface, QueryRunner } from 'typeorm';
import { validateChileanRut } from '../../common/utils/rut.util';

const provider = `lower(nullif(btrim(regexp_replace(provider, '[[:space:]]+', ' ', 'g')), ''))`;
const account = `nullif(btrim(regexp_replace(account_number, '[[:space:]]+', ' ', 'g')), '')`;
const payment = `(is_paid = (paid_at IS NOT NULL)) AND
  (paid_at IS NULL OR paid_at BETWEEN DATE '0001-01-01' AND DATE '9999-12-31')`;
const invoice = `(sii_number IS NOT NULL AND sii_number > 0) OR
  (sii_number IS NULL AND status = 'PENDING' AND paid_at IS NULL
    AND credit_note_number IS NULL AND credit_note_date IS NULL AND credit_note_reason IS NULL)`;
const purchase = `document_type <> 'INVOICE' OR
  (supplier_rut IS NOT NULL AND supplier_rut ~ '[0-9]')`;

export class FinalIntegrity1797340000000 implements MigrationInterface {
  name = 'FinalIntegrity1797340000000';

  public async up(runner: QueryRunner): Promise<void> {
    // Report every affected ID before the first DDL statement. Never rewrite history.
    const duplicates: { ids: string[] }[] = await runner.query(`
      SELECT array_agg(id ORDER BY id) AS ids FROM debts
      WHERE service_type <> 'OTRO'
      GROUP BY service_type, period, ${provider}, ${account}
      HAVING count(*) > 1
    `);
    const problems: string[] = duplicates.map(
      (row) => 'duplicate debts: ' + row.ids.join(', '),
    );
    const checks = [
      ['debt payments', `SELECT id FROM debts WHERE NOT (${payment})`],
      [
        'invoice SII or draft activity',
        `SELECT id FROM invoices WHERE NOT (${invoice})`,
      ],
      [
        'project line totals',
        'SELECT id FROM project_details WHERE total <> round(quantity * unit_price)',
      ],
    ];
    for (const [label, sql] of checks) {
      const rows: { id: string }[] = await runner.query(sql);
      if (rows.length)
        problems.push(label + ': ' + rows.map((row) => row.id).join(', '));
    }
    const purchases: { id: string; supplier_rut: string | null }[] =
      await runner.query(
        "SELECT id, supplier_rut FROM purchase_documents WHERE document_type = 'INVOICE' OR supplier_rut IS NOT NULL",
      );
    for (const row of purchases) {
      if (
        !row.supplier_rut ||
        !/^[0-9kK.\s-]+$/.test(row.supplier_rut) ||
        !validateChileanRut(row.supplier_rut)
      ) {
        problems.push('purchase RUT: ' + row.id);
      }
    }
    if (problems.length)
      throw new Error(
        'Manual review required before migration. ' + problems.join('; '),
      );

    await runner.query(`CREATE UNIQUE INDEX uq_debt_monthly_service
      ON debts (service_type, period, (${provider}), (${account}))
      NULLS NOT DISTINCT WHERE service_type <> 'OTRO'`);
    await runner.query(
      `ALTER TABLE debts ADD CONSTRAINT chk_debt_payment CHECK (${payment})`,
    );
    await runner.query(
      `ALTER TABLE invoices ADD CONSTRAINT chk_invoice_draft CHECK (${invoice})`,
    );
    await runner.query(
      `ALTER TABLE purchase_documents ADD CONSTRAINT chk_purchase_invoice_rut CHECK (${purchase})`,
    );
    await runner.query(
      'ALTER TABLE project_details ADD CONSTRAINT chk_project_line_total CHECK (total = round(quantity * unit_price))',
    );
  }

  public async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE project_details DROP CONSTRAINT chk_project_line_total',
    );
    await runner.query(
      'ALTER TABLE purchase_documents DROP CONSTRAINT chk_purchase_invoice_rut',
    );
    await runner.query(
      'ALTER TABLE invoices DROP CONSTRAINT chk_invoice_draft',
    );
    await runner.query('ALTER TABLE debts DROP CONSTRAINT chk_debt_payment');
    await runner.query('DROP INDEX uq_debt_monthly_service');
  }
}
