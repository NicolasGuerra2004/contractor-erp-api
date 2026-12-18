import type { DataSource } from 'typeorm';
import { digest, type ImportantAlert, type TelegramLimits } from './telegram';

const lockNamespace = 1163028564;

export async function reserveTelegramDigest(
  db: Pick<DataSource, 'transaction'>,
  recipient: string,
  day: string,
  alerts: ImportantAlert[],
  limits: TelegramLimits,
): Promise<ImportantAlert[]> {
  return db.transaction(async (manager) => {
    const month = day.slice(0, 7);
    await manager.query(
      'SELECT pg_advisory_xact_lock($1::integer, hashtext($2))',
      [lockNamespace, month],
    );

    if (
      limits.daily === 0 ||
      limits.monthlyPerRecipient === 0 ||
      limits.monthlyGlobal === 0
    )
      return [];

    const [daily] = await manager.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM erp_jobs.telegram_dispatches
       WHERE recipient_chat_id=$1 AND scheduled_on=$2::date`,
      [recipient, day],
    );
    if (Number(daily.count) >= limits.daily) return [];

    const monthRange = (dateParameter: number) =>
      `scheduled_on >= date_trunc('month',$${dateParameter}::date)::date
       AND scheduled_on < (date_trunc('month',$${dateParameter}::date) + interval '1 month')::date`;
    const [recipientMonth] = await manager.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM erp_jobs.telegram_dispatches
       WHERE recipient_chat_id=$1 AND ${monthRange(2)}`,
      [recipient, day],
    );
    const [globalMonth] = await manager.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM erp_jobs.telegram_dispatches
       WHERE ${monthRange(1)}`,
      [day],
    );
    const recipientRemaining =
      limits.monthlyPerRecipient - Number(recipientMonth.count);
    const globalRemaining = limits.monthlyGlobal - Number(globalMonth.count);
    if (recipientRemaining <= 0 || globalRemaining <= 0) return [];

    const obligationIds = [
      ...new Set(alerts.map((alert) => alert.obligationId)),
    ];
    const recorded = await manager.query<
      { obligation_id: string; due_date: string; urgency: number }[]
    >(
      `SELECT obligation_id,due_date::text AS due_date,urgency
       FROM erp_jobs.telegram_reminders
       WHERE recipient_chat_id=$1 AND obligation_id=ANY($2::text[])`,
      [recipient, obligationIds],
    );
    const sent = new Set(
      recorded.map(
        (row) => row.obligation_id + '|' + row.due_date + '|' + row.urgency,
      ),
    );
    const fresh = alerts.filter(
      (alert) =>
        !sent.has(
          alert.obligationId + '|' + alert.dueDate + '|' + alert.urgency,
        ),
    );
    const remaining = Math.min(recipientRemaining, globalRemaining);
    const prioritized =
      remaining <= 2 ? fresh.filter((alert) => alert.urgency >= 2) : fresh;
    const selected = digest(prioritized, day).alerts;
    if (!selected.length) return [];

    const dispatch = await manager.query<{ recipient_chat_id: string }[]>(
      `INSERT INTO erp_jobs.telegram_dispatches(recipient_chat_id,scheduled_on)
       VALUES ($1,$2::date)
       ON CONFLICT DO NOTHING
       RETURNING recipient_chat_id`,
      [recipient, day],
    );
    if (!dispatch.length) return [];

    const claims = selected.map(({ obligationId, dueDate, urgency }) => ({
      obligation_id: obligationId,
      due_date: dueDate,
      urgency,
    }));
    const inserted = await manager.query<{ obligation_id: string }[]>(
      `INSERT INTO erp_jobs.telegram_reminders(
         recipient_chat_id,obligation_id,due_date,urgency
       )
       SELECT $1,obligation_id,due_date,urgency
       FROM jsonb_to_recordset($2::jsonb)
         AS claim(obligation_id text,due_date date,urgency smallint)
       ON CONFLICT DO NOTHING
       RETURNING obligation_id`,
      [recipient, JSON.stringify(claims)],
    );
    if (inserted.length !== selected.length)
      throw Error('Telegram reminder reservation conflict');
    return selected;
  });
}
