import { getChileTodayString } from '../common/utils/date.util';
import type { notifications } from './notifications';

type AlertRows = Awaited<ReturnType<typeof notifications>>;
export type Urgency = 1 | 2 | 3;
export type ImportantAlert = {
  obligationId: string;
  kind: string;
  days: number;
  dueDate: string;
  urgency: Urgency;
  commercialSheet: string | null;
  installment: number | null;
  siiNumber: number | null;
  amount: number | null;
};
export type TelegramLimits = {
  daily: number;
  monthlyPerRecipient: number;
  monthlyGlobal: number;
};
export type ReserveAlerts = (
  recipient: string,
  day: string,
  alerts: ImportantAlert[],
  limits: TelegramLimits,
) => Promise<ImportantAlert[]>;

const labels: Record<string, string> = {
  overdue: 'Factura vencida',
  today: 'Factura para hoy',
  soon: 'Factura próxima',
  plan_overdue: 'Cuota vencida',
  plan_soon: 'Cuota próxima',
  account_overdue: 'Cuenta vencida',
  account_today: 'Cuenta para hoy',
  account_soon: 'Cuenta próxima',
};

function configuredLimit(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  maximum: number,
) {
  const raw = env[name];
  if (raw === undefined) return fallback;
  if (!/^(?:0|[1-9]\d*)$/.test(raw)) throw Error('Invalid Telegram limits');
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit > maximum)
    throw Error('Invalid Telegram limits');
  return limit;
}

export function telegramLimits(env: NodeJS.ProcessEnv): TelegramLimits {
  return {
    daily: configuredLimit(env, 'TELEGRAM_DAILY_LIMIT', 1, 1),
    monthlyPerRecipient: configuredLimit(env, 'TELEGRAM_MONTHLY_LIMIT', 12, 12),
    monthlyGlobal: configuredLimit(
      env,
      'TELEGRAM_GLOBAL_MONTHLY_LIMIT',
      36,
      36,
    ),
  };
}

export function authorizedRecipients(env: NodeJS.ProcessEnv): string[] {
  const list = env.TELEGRAM_CHAT_IDS;
  const legacy = env.TELEGRAM_CHAT_ID;
  if (list && legacy) throw Error('Invalid Telegram recipient configuration');
  const value = list ?? legacy;
  if (!value) return [];
  const recipients = value.split(',').map((recipient) => recipient.trim());
  if (
    recipients.length > 3 ||
    recipients.some((recipient) => !/^[1-9]\d{0,19}$/.test(recipient)) ||
    new Set(recipients).size !== recipients.length
  )
    throw Error('Invalid Telegram recipient configuration');
  return recipients;
}

export function importantAlerts(rows: AlertRows): ImportantAlert[] {
  const alerts: ImportantAlert[] = [];
  for (const row of rows) {
    if (!Object.hasOwn(labels, row.kind) || row.days === null) continue;
    const days = Number(row.days);
    if (!Number.isInteger(days) || days > 7) continue;
    const dueDate = row.expected_date ?? row.account?.due_date;
    if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) continue;
    let obligationId: string;
    if (row.kind.startsWith('account_')) {
      obligationId = 'account:' + row.id;
    } else if (row.kind.startsWith('plan_')) {
      if (row.installment === null || row.installment === undefined) continue;
      obligationId = 'plan:' + row.id + ':' + row.installment;
    } else {
      if (!row.invoice_id) continue;
      obligationId = 'invoice:' + row.invoice_id;
    }
    alerts.push({
      obligationId,
      kind: row.kind,
      days,
      dueDate,
      urgency: days < 0 ? 3 : days <= 1 ? 2 : 1,
      commercialSheet: row.commercial_sheet,
      installment: row.installment ?? null,
      siiNumber: row.sii_number,
      amount: row.amount ?? row.account?.amount ?? null,
    });
  }
  return alerts.sort(
    (a, b) =>
      b.urgency - a.urgency ||
      a.days - b.days ||
      a.obligationId.localeCompare(b.obligationId),
  );
}

export function digest(alerts: ImportantAlert[], day: string) {
  const ordered = [...alerts].sort(
    (a, b) =>
      b.urgency - a.urgency ||
      a.days - b.days ||
      a.obligationId.localeCompare(b.obligationId),
  );
  const lines = ['ERP · ' + day + ' · ' + ordered.length + ' recordatorios'];
  const selected: ImportantAlert[] = [];
  for (const alert of ordered) {
    if (selected.length >= 25) break;
    const amount =
      alert.amount === null ? null : '$' + alert.amount.toLocaleString('es-CL');
    const line = [
      labels[alert.kind],
      alert.commercialSheet && 'Folio ' + alert.commercialSheet,
      alert.installment && 'Cuota ' + alert.installment,
      alert.siiNumber && 'SII ' + alert.siiNumber,
      alert.dueDate,
      amount,
    ]
      .filter(Boolean)
      .join(' · ');
    if (lines.join('\n').length + line.length + 1 > 3900) break;
    lines.push(line);
    selected.push(alert);
  }
  if (!selected.length) return { text: '', alerts: [] as ImportantAlert[] };
  if (selected.length < ordered.length) {
    const more =
      'Otras ' + (ordered.length - selected.length) + ' alertas en el ERP.';
    if (lines.join('\n').length + more.length + 1 <= 4096) lines.push(more);
  }
  return { text: lines.join('\n'), alerts: selected };
}

export async function sendDaily(
  env: NodeJS.ProcessEnv,
  load: () => Promise<AlertRows>,
  reserve: ReserveAlerts,
  send = fetch,
  day = getChileTodayString(),
) {
  if (env.TELEGRAM_ENABLED !== 'true') return 'disabled';
  if (env.TELEGRAM_PAYMENTS_ENABLED !== 'false')
    throw Error('Telegram payment notifications must remain disabled');
  const token = env.TELEGRAM_BOT_TOKEN;
  const recipients = authorizedRecipients(env);
  if (!token || !recipients.length) return 'disabled';
  if (!/^\d+:[\w-]+$/.test(token))
    throw Error('Invalid Telegram configuration');
  const limits = telegramLimits(env);
  const alerts = importantAlerts(await load());
  if (!alerts.length) return 'empty';

  let sent = 0;
  let failed = 0;
  for (const recipient of recipients) {
    const reserved = await reserve(recipient, day, alerts, limits);
    if (!reserved.length) continue;
    const message = digest(reserved, day);
    if (!message.text) continue;
    try {
      const response = await send(
        'https://api.telegram.org/bot' + token + '/sendMessage',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          redirect: 'error',
          body: JSON.stringify({
            chat_id: recipient,
            text: message.text,
            protect_content: true,
          }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (
        !response.ok ||
        ((await response.json()) as { ok?: boolean }).ok !== true
      )
        throw Error();
      sent++;
    } catch {
      failed++;
    }
  }
  if (failed) throw Error('Telegram delivery not confirmed');
  return sent ? 'sent' : 'empty';
}
