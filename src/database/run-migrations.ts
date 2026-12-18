// Standalone Cloud Run Job. Do not bootstrap Nest, seed an admin or access B2 here.
import { applyReleaseMigration } from './release-schema';
import db from '../config/typeorm.config';

async function runMigrations() {
  if (process.env.NODE_ENV !== 'production' || process.env.DB_SSL !== 'true') {
    throw new Error(
      'The production migration job requires NODE_ENV=production and DB_SSL=true',
    );
  }
  for (const name of ['DB_HOST', 'DB_NAME', 'DB_USERNAME', 'DB_PASSWORD']) {
    if (!process.env[name]) throw new Error('Missing ' + name);
  }

  db.setOptions({ installExtensions: false });
  await db.initialize();
  try {
    const applied = await applyReleaseMigration(db);
    console.log(
      'Applied migrations:',
      applied.map(({ name }) => name),
    );
  } finally {
    await db.destroy();
  }
}

void runMigrations().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  // The existing integrity checks report only categories and record IDs.
  if (
    message.startsWith('Manual review required before migration.') ||
    message.startsWith('Incompatible invoice credit notes.')
  ) {
    console.error(message);
  } else {
    console.error(
      'Production migration failed. Check environment, TLS, database permissions and schema.',
    );
  }
  process.exitCode = 1;
});
