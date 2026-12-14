import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditHardening1797280876087 implements MigrationInterface {
  name = 'AuditHardening1797280876087';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "invoices" ADD "pdf_path" text`);
    await queryRunner.query(
      `ALTER TABLE "users" ALTER COLUMN "roles" SET DEFAULT '{user}'`,
    );
    await queryRunner.query(
      `ALTER TABLE "project_details" ALTER COLUMN "quantity" TYPE numeric(10,2) USING "quantity"::numeric(10,2)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_purchase_document_supplier" ON "purchase_documents"  ("supplier_rut", "document_type", "document_number") WHERE "supplier_rut" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."uq_purchase_document_supplier"`,
    );
    await queryRunner.query(`DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM "project_details" WHERE "quantity" <> trunc("quantity")) THEN
          RAISE EXCEPTION 'Cannot revert while fractional project quantities exist';
        END IF;
      END;
    $$`);
    await queryRunner.query(
      `ALTER TABLE "project_details" ALTER COLUMN "quantity" TYPE integer USING "quantity"::integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ALTER COLUMN "roles" SET DEFAULT '{admin}'`,
    );
    await queryRunner.query(`ALTER TABLE "invoices" DROP COLUMN "pdf_path"`);
  }
}
