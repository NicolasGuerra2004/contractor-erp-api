import { MigrationInterface, QueryRunner } from 'typeorm';

const monthlyIndex = `CREATE UNIQUE INDEX uq_debt_monthly_service
 ON debts (service_type, period,
 (lower(nullif(btrim(regexp_replace(provider,'[[:space:]]+',' ','g')),''))),
 (nullif(btrim(regexp_replace(account_number,'[[:space:]]+',' ','g')),'')))
 NULLS NOT DISTINCT WHERE service_type <> 'OTRO'`;

export class PaymentPlans1797360000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    // Old folios have no recorded forecast. Existing accounts were entered as monthly services.
    await db.query(`ALTER TABLE projects ADD COLUMN payment_plan jsonb;
     ALTER TABLE debts ADD COLUMN recurrence varchar(10) NOT NULL DEFAULT 'MONTHLY'
        CONSTRAINT chk_debt_recurrence CHECK (recurrence IN ('MONTHLY','ONE_TIME'));
     DROP INDEX uq_debt_monthly_service;
     ${monthlyIndex} AND recurrence='MONTHLY'`);
  }
  async down(db: QueryRunner) {
    const [row] =
      await db.query(`SELECT EXISTS(SELECT 1 FROM projects WHERE payment_plan IS NOT NULL)
      OR EXISTS(SELECT 1 FROM debts WHERE recurrence='ONE_TIME') AS used`);
    if (row.used)
      throw new Error(
        'Payment plans or one-time accounts exist. Reverting would discard data.',
      );
    await db.query(`DROP INDEX uq_debt_monthly_service;
     ${monthlyIndex};
     ALTER TABLE debts DROP COLUMN recurrence;
     ALTER TABLE projects DROP COLUMN payment_plan`);
  }
}
