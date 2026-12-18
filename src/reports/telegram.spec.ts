import {
  sendDaily,
  importantAlerts,
  authorizedRecipients,
  telegramLimits,
} from './telegram';
import type { notifications } from './notifications';

type Rows = Awaited<ReturnType<typeof notifications>>;
const env = {
  TELEGRAM_ENABLED: 'true',
  TELEGRAM_PAYMENTS_ENABLED: 'false',
  TELEGRAM_BOT_TOKEN: '123:synthetic',
  TELEGRAM_CHAT_IDS: '101,202',
};
const rows: Rows = [
  {
    id: 'project-1',
    kind: 'overdue',
    sheet: 21,
    commercial_sheet: '21-2',
    invoice_id: 'invoice-2',
    sii_number: 345,
    days: -2,
    amount: 1200,
    expected_date: '2026-01-10',
  },
  {
    id: 'project-1',
    kind: 'plan_soon',
    sheet: 21,
    commercial_sheet: '21-2',
    invoice_id: null,
    sii_number: null,
    days: 7,
    installment: 3,
    amount: 800,
    expected_date: '2026-01-19',
  },
  {
    id: 'debt-1',
    kind: 'account_today',
    sheet: null,
    commercial_sheet: null,
    invoice_id: null,
    sii_number: null,
    days: 0,
    account: { due_date: '2026-01-12', amount: 500 },
  },
  {
    id: 'project-1',
    kind: 'unbilled',
    sheet: 21,
    commercial_sheet: '21-2',
    invoice_id: null,
    sii_number: null,
    days: null,
  },
];
const load = async () => rows;
const successfulSend = () =>
  jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ ok: true }),
  });

it('accepts at most three positive private chat IDs without discovery', () => {
  expect(authorizedRecipients({ TELEGRAM_CHAT_IDS: '101, 202,303' })).toEqual([
    '101',
    '202',
    '303',
  ]);
  expect(() =>
    authorizedRecipients({ TELEGRAM_CHAT_IDS: '101,202,303,404' }),
  ).toThrow('Invalid Telegram recipient configuration');
  expect(() => authorizedRecipients({ TELEGRAM_CHAT_IDS: '101,-202' })).toThrow(
    'Invalid Telegram recipient configuration',
  );
  expect(() => authorizedRecipients({ TELEGRAM_CHAT_IDS: '101,101' })).toThrow(
    'Invalid Telegram recipient configuration',
  );
});

it('maps only important obligations into escalation tiers', () => {
  expect(
    importantAlerts(rows).map((alert) => [alert.obligationId, alert.urgency]),
  ).toEqual([
    ['invoice:invoice-2', 3],
    ['account:debt-1', 2],
    ['plan:project-1:3', 1],
  ]);
});

it('keeps configurable limits at or below the policy ceilings', () => {
  expect(telegramLimits({ TELEGRAM_MONTHLY_LIMIT: '4' })).toEqual({
    daily: 1,
    monthlyPerRecipient: 4,
    monthlyGlobal: 36,
  });
  expect(() => telegramLimits({ TELEGRAM_MONTHLY_LIMIT: '13' })).toThrow(
    'Invalid Telegram limits',
  );
  expect(() => telegramLimits({ TELEGRAM_DAILY_LIMIT: '2' })).toThrow(
    'Invalid Telegram limits',
  );
});

it('sends one grouped message to each authorized recipient and skips empty or reserved days', async () => {
  const reserve = jest.fn(async (_recipient, _day, alerts) => alerts);
  const send = successfulSend();
  expect(await sendDaily({}, load, reserve, send)).toBe('disabled');
  await expect(
    sendDaily(
      { ...env, TELEGRAM_PAYMENTS_ENABLED: 'true' },
      load,
      reserve,
      send,
      '2026-01-12',
    ),
  ).rejects.toThrow('Telegram payment notifications must remain disabled');
  await expect(
    sendDaily(env, async () => [], reserve, send, '2026-01-12'),
  ).resolves.toBe('empty');
  await expect(
    sendDaily(env, load, async () => [], send, '2026-01-12'),
  ).resolves.toBe('empty');

  await expect(sendDaily(env, load, reserve, send, '2026-01-12')).resolves.toBe(
    'sent',
  );
  expect(reserve).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(2);
  const body = JSON.parse(send.mock.calls[0][1].body as string) as {
    chat_id: string;
    text: string;
    protect_content: boolean;
  };
  expect(body.chat_id).toBe('101');
  expect(body.protect_content).toBe(true);
  expect(body.text).toContain('Factura vencida');
  expect(body.text).toContain('Cuota próxima');
  expect(body.text.length).toBeLessThanOrEqual(4096);
});

it('redacts transport failures and does not retry', async () => {
  const tokenAndRecipient = '123:synthetic 101';
  const send = jest.fn().mockRejectedValue(Error(tokenAndRecipient));
  await expect(
    sendDaily(
      env,
      load,
      async (_recipient, _day, alerts) => alerts,
      send,
      '2026-01-12',
    ),
  ).rejects.toThrow(/^Telegram delivery not confirmed$/);
  expect(send).toHaveBeenCalledTimes(2);
});
