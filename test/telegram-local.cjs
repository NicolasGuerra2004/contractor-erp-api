const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { parse } = require('dotenv');
const { reserveTelegramDigest } = require('../dist/reports/telegram-store');

const config = parse(readFileSync('.env'));
if (!['localhost', '127.0.0.1', '::1'].includes(config.DB_HOST))
  throw Error('Telegram PostgreSQL tests require loopback only');
const database = 'telegram_test_' + randomUUID().replaceAll('-', '');
const connection = {
  type: 'postgres',
  host: config.DB_HOST,
  port: Number(config.DB_PORT || 5432),
  username: config.DB_USERNAME,
  password: config.DB_PASSWORD,
  ssl: false,
  installExtensions: false,
  entities: [],
  migrations: [],
  synchronize: false,
};
const admin = new DataSource({ ...connection, database: 'postgres' });
let dbA;
let dbB;
let created = false;
const limits = {
  daily: 1,
  monthlyPerRecipient: 12,
  monthlyGlobal: 36,
};
const alert = (obligationId, dueDate, urgency) => ({
  obligationId,
  kind: urgency === 3 ? 'overdue' : urgency === 2 ? 'today' : 'soon',
  days: urgency === 3 ? -1 : urgency === 2 ? 0 : 7,
  dueDate,
  urgency,
  commercialSheet: 'test',
  installment: null,
  siiNumber: 1,
  amount: 1000,
});

async function run() {
  await admin.initialize();
  await admin.query('CREATE DATABASE "' + database + '"');
  created = true;
  const options = { ...connection, database };
  dbA = new DataSource(options);
  dbB = new DataSource(options);
  await Promise.all([dbA.initialize(), dbB.initialize()]);
  await dbA.query('CREATE SCHEMA erp_jobs');
  await dbA.query(`
    CREATE TABLE erp_jobs.telegram_dispatches (
      recipient_chat_id text NOT NULL,
      scheduled_on date NOT NULL,
      reserved_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (recipient_chat_id, scheduled_on)
    );
    CREATE TABLE erp_jobs.telegram_reminders (
      recipient_chat_id text NOT NULL,
      obligation_id text NOT NULL,
      due_date date NOT NULL,
      urgency smallint NOT NULL CHECK (urgency BETWEEN 1 AND 3),
      reserved_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (recipient_chat_id, obligation_id, due_date, urgency)
    );
  `);

  const recipient = '101';
  const first = alert('invoice:changed-date', '2040-01-08', 1);
  assert.equal(
    (await reserveTelegramDigest(dbA, recipient, '2040-01-01', [first], limits))
      .length,
    1,
  );
  assert.equal(
    (await reserveTelegramDigest(dbA, recipient, '2040-01-01', [first], limits))
      .length,
    0,
    'one dispatch per recipient and day',
  );
  assert.equal(
    (await reserveTelegramDigest(dbA, recipient, '2040-01-02', [first], limits))
      .length,
    0,
    'same urgency is not repeated on later days',
  );
  assert.equal(
    (
      await reserveTelegramDigest(
        dbA,
        recipient,
        '2040-01-02',
        [alert('invoice:changed-date', '2040-01-09', 1)],
        limits,
      )
    ).length,
    1,
    'a changed due date receives a new reminder identity',
  );
  assert.equal(
    (
      await reserveTelegramDigest(
        dbA,
        recipient,
        '2040-01-03',
        [alert('invoice:changed-date', '2040-01-09', 2)],
        limits,
      )
    ).length,
    1,
    'an urgency escalation can be sent once',
  );
  assert.equal(
    (
      await reserveTelegramDigest(
        dbA,
        recipient,
        '2040-01-04',
        [alert('invoice:missed-run', '2040-01-01', 3)],
        limits,
      )
    ).length,
    1,
    'an omitted run is caught at the current urgency',
  );

  const concurrent = await Promise.all([
    reserveTelegramDigest(
      dbA,
      '202',
      '2040-02-01',
      [alert('invoice:concurrent', '2040-02-02', 2)],
      limits,
    ),
    reserveTelegramDigest(
      dbB,
      '202',
      '2040-02-01',
      [alert('invoice:concurrent', '2040-02-02', 2)],
      limits,
    ),
  ]);
  assert.equal(
    concurrent.flat().length,
    1,
    'concurrent runs reserve only once',
  );

  for (let day = 1; day <= 12; day++) {
    const date = '2040-03-' + String(day).padStart(2, '0');
    assert.equal(
      (
        await reserveTelegramDigest(
          dbA,
          '303',
          date,
          [alert('invoice:monthly-' + day, '2040-02-01', 3)],
          limits,
        )
      ).length,
      1,
    );
  }
  assert.equal(
    (
      await reserveTelegramDigest(
        dbA,
        '303',
        '2040-03-13',
        [alert('invoice:monthly-overflow', '2040-02-01', 3)],
        limits,
      )
    ).length,
    0,
    'per-recipient monthly cap is enforced',
  );

  const capped = { ...limits, monthlyGlobal: 2 };
  assert.equal(
    (
      await reserveTelegramDigest(
        dbA,
        '401',
        '2040-04-01',
        [alert('invoice:global-1', '2040-04-02', 3)],
        capped,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await reserveTelegramDigest(
        dbA,
        '402',
        '2040-04-01',
        [alert('invoice:global-2', '2040-04-02', 3)],
        capped,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await reserveTelegramDigest(
        dbA,
        '403',
        '2040-04-01',
        [alert('invoice:global-overflow', '2040-04-02', 3)],
        capped,
      )
    ).length,
    0,
    'global monthly cap is enforced',
  );

  const priorityLimits = { ...limits, monthlyPerRecipient: 1 };
  assert.deepEqual(
    (
      await reserveTelegramDigest(
        dbA,
        '501',
        '2040-05-01',
        [
          alert('invoice:week', '2040-05-08', 1),
          alert('invoice:urgent', '2040-05-02', 2),
        ],
        priorityLimits,
      )
    ).map((item) => item.obligationId),
    ['invoice:urgent'],
    'the last monthly message is reserved for urgent items',
  );
  console.log('Telegram PostgreSQL isolation tests passed');
}

void run()
  .catch((error) => {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('Telegram PostgreSQL isolation test failed:', message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (dbA?.isInitialized) await dbA.destroy();
    if (dbB?.isInitialized) await dbB.destroy();
    if (admin.isInitialized) {
      if (created) {
        await admin.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1',
          [database],
        );
        await admin.query('DROP DATABASE "' + database + '"');
      }
      await admin.destroy();
    }
  });
