import { MigrationInterface, QueryRunner } from 'typeorm';

const resources = [
  'clients',
  'projects',
  'invoices',
  'project_orders',
  'purchase_documents',
  'materials',
  'debts',
];

export class AlertPreferences1797390000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE alert_preferences (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        occurrence text NOT NULL,
        state text NOT NULL CHECK (state IN ('seen','hidden')),
        PRIMARY KEY(user_id, occurrence)
      );
      CREATE TABLE change_revisions (
        scope text PRIMARY KEY, revision bigint NOT NULL
      );
      CREATE TABLE alert_cycles (
        resource_id uuid NOT NULL, family text NOT NULL, cycle bigint NOT NULL,
        PRIMARY KEY(resource_id,family)
      );
      CREATE FUNCTION publish_revision() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE key text := TG_TABLE_NAME;
      BEGIN
        IF TG_TABLE_NAME='alert_preferences' THEN
          key := 'alerts:' || coalesce(NEW.user_id, OLD.user_id)::text;
        END IF;
        INSERT INTO change_revisions VALUES(key,1) ON CONFLICT(scope)
          DO UPDATE SET revision=change_revisions.revision+1;
        RETURN NULL;
      END $$;
      CREATE TRIGGER revision AFTER INSERT OR UPDATE OR DELETE ON alert_preferences
        FOR EACH ROW EXECUTE FUNCTION publish_revision();
      CREATE FUNCTION advance_cycle(resource uuid, category text) RETURNS void LANGUAGE sql AS $$
        INSERT INTO alert_cycles VALUES(resource,category,1) ON CONFLICT(resource_id,family)
          DO UPDATE SET cycle=alert_cycles.cycle+1
      $$;
      CREATE FUNCTION renew_alerts() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_TABLE_NAME='projects' THEN
          IF OLD.status IS DISTINCT FROM NEW.status OR OLD.requires_order IS DISTINCT FROM NEW.requires_order
             OR OLD.payment_plan IS DISTINCT FROM NEW.payment_plan OR OLD.total_net<>NEW.total_net THEN
            PERFORM advance_cycle(NEW.id,'work');
          END IF;
        ELSIF TG_TABLE_NAME='debts' THEN
          IF OLD.is_paid<>NEW.is_paid OR OLD.due_date<>NEW.due_date THEN
            PERFORM advance_cycle(NEW.id,'payment');
          END IF;
        ELSE
          IF OLD.status IS DISTINCT FROM NEW.status OR OLD.due_date IS DISTINCT FROM NEW.due_date
            OR OLD.project_id IS DISTINCT FROM NEW.project_id OR OLD.sii_number IS DISTINCT FROM NEW.sii_number THEN
            PERFORM advance_cycle(NEW.id,'payment');
          END IF;
          IF OLD.pdf_path IS DISTINCT FROM NEW.pdf_path THEN PERFORM advance_cycle(NEW.id,'pdf'); END IF;
          IF (OLD.sii_number IS NOT NULL OR NEW.sii_number IS NOT NULL) AND
             (OLD.status IS DISTINCT FROM NEW.status OR OLD.project_id IS DISTINCT FROM NEW.project_id
              OR OLD.total_amount IS DISTINCT FROM NEW.total_amount OR OLD.sii_number IS DISTINCT FROM NEW.sii_number
              OR OLD.installment_number IS DISTINCT FROM NEW.installment_number) THEN
            PERFORM advance_cycle(NEW.project_id,'billing');
            IF OLD.project_id IS NOT NULL AND OLD.project_id <> NEW.project_id THEN
              PERFORM advance_cycle(OLD.project_id,'billing');
            END IF;
          END IF;
        END IF;
        RETURN NULL;
      END $$;
      CREATE TRIGGER alert_cycle AFTER UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION renew_alerts();
      CREATE TRIGGER alert_cycle AFTER UPDATE ON debts FOR EACH ROW EXECUTE FUNCTION renew_alerts();
      CREATE TRIGGER alert_cycle AFTER INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION renew_alerts();
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='erp_api') THEN
          GRANT SELECT, INSERT, UPDATE, DELETE ON alert_preferences TO erp_api;
          GRANT SELECT, INSERT, UPDATE ON change_revisions, alert_cycles TO erp_api;
        END IF;
      END $$;
    `);
    for (const table of resources)
      await db.query(`CREATE TRIGGER revision AFTER INSERT OR UPDATE OR DELETE ON ${table}
        FOR EACH STATEMENT EXECUTE FUNCTION publish_revision()`);
  }

  async down(db: QueryRunner) {
    await db.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM alert_preferences) THEN
          RAISE EXCEPTION 'Cannot revert: preserve personal alert preferences first.';
        END IF;
      END $$;
      DROP TRIGGER alert_cycle ON projects;
      DROP TRIGGER alert_cycle ON invoices;
      DROP TRIGGER alert_cycle ON debts;
      DROP FUNCTION renew_alerts();
      DROP FUNCTION advance_cycle(uuid,text);
    `);
    for (const table of resources)
      await db.query(`DROP TRIGGER revision ON ${table}`);
    await db.query(
      'DROP TABLE alert_preferences, alert_cycles, change_revisions; DROP FUNCTION publish_revision()',
    );
  }
}
