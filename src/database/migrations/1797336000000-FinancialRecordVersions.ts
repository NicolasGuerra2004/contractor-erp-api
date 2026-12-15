import { MigrationInterface, QueryRunner } from 'typeorm';

const validCreditNote = `
  ("status" = 'CANCELLED' AND "credit_note_number" IS NOT NULL AND "credit_note_date" IS NOT NULL)
  OR
  ("status" <> 'CANCELLED' AND "credit_note_number" IS NULL AND "credit_note_date" IS NULL AND "credit_note_reason" IS NULL)
`;

export class FinancialRecordVersions1797336000000 implements MigrationInterface {
  name = 'FinancialRecordVersions1797336000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const incompatible: { id: string }[] = await queryRunner.query(`
      SELECT "id" FROM "invoices"
      WHERE NOT (${validCreditNote})
      ORDER BY "id" LIMIT 10
    `);
    if (incompatible.length) {
      throw new Error(
        'Incompatible invoice credit notes. Review before migrating. First IDs: ' +
          incompatible.map(({ id }) => id).join(', '),
      );
    }

    await queryRunner.query(`
      ALTER TABLE "invoices"
        ADD "version" integer NOT NULL DEFAULT 1,
        ADD CONSTRAINT "chk_invoice_credit_note" CHECK (${validCreditNote})
    `);
    await queryRunner.query(
      'ALTER TABLE "projects" ADD "version" integer NOT NULL DEFAULT 1',
    );
    await queryRunner.query(
      'ALTER TABLE "purchase_documents" ADD "version" integer NOT NULL DEFAULT 1',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "purchase_documents" DROP COLUMN "version"',
    );
    await queryRunner.query('ALTER TABLE "projects" DROP COLUMN "version"');
    await queryRunner.query(`
      ALTER TABLE "invoices"
        DROP CONSTRAINT "chk_invoice_credit_note",
        DROP COLUMN "version"
    `);
  }
}
