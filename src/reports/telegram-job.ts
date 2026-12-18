import db from '../config/typeorm.config';
import { authorizedRecipients, sendDaily, telegramLimits } from './telegram';
import { reserveTelegramDigest } from './telegram-store';
import { notifications } from './notifications';

async function run() {
  const env = process.env;
  if (env.TELEGRAM_ENABLED !== 'true') return;
  if (env.TELEGRAM_PAYMENTS_ENABLED !== 'false')
    throw Error('Telegram payment notifications must remain disabled');
  if (!env.TELEGRAM_BOT_TOKEN || !authorizedRecipients(env).length) return;
  telegramLimits(env);
  if (
    env.NODE_ENV !== 'production' ||
    env.DB_SSL !== 'true' ||
    env.DB_USERNAME !== 'erp_telegram'
  )
    throw Error('Invalid Telegram Job database configuration');
  db.setOptions({ installExtensions: false });
  await db.initialize();
  try {
    const status = await sendDaily(
      env,
      () => notifications(db, true, true),
      (recipient, day, alerts, limits) =>
        reserveTelegramDigest(db, recipient, day, alerts, limits),
    );
    console.log('Telegram daily check', status);
  } finally {
    await db.destroy();
  }
}
void run().catch(() => {
  console.error(
    'Daily summary failed. Verify configuration and delivery before retrying.',
  );
  process.exitCode = 1;
});
