import type { DataSource } from 'typeorm';
import type { Debt } from '../debts/entities/debt.entity';
import { getChileTodayString } from '../common/utils/date.util';
export async function notifications(
  db: Pick<DataSource, 'query'>,
  accounts = false,
  detailed = false,
) {
  accounts ||= detailed;
  const today = getChileTodayString();
  // Opt in so previous desktop clients only receive links to folios.
  const detailedAlerts = detailed
    ? `
      UNION ALL
      SELECT p.id,p.sheet,p.folio,i.id,i.sii_number,NULL,'missing_pdf',
        NULL::jsonb, i.installment_number,i.total_amount::bigint,NULL
      FROM issued i JOIN summary p ON p.id=i.project_id
      WHERE NOT i.has_pdf AND p.status IN ('PENDING','COMPLETED')
      UNION ALL
      SELECT p.id,p.sheet,p.folio,NULL,NULL,NULL,'missing_order',NULL,NULL,NULL,NULL
      FROM summary p WHERE p.status='COMPLETED'
        AND NOT EXISTS(SELECT 1 FROM project_orders o WHERE o.project_id=p.id)
        AND NOT EXISTS(SELECT 1 FROM issued i WHERE i.project_id=p.id AND nullif(btrim(i.purchase_order_number),'') IS NOT NULL)
      UNION ALL
      SELECT p.id,p.sheet,p.folio,NULL,NULL,NULL,'partial',NULL,NULL,p.balance,NULL
      FROM summary p WHERE p.status='COMPLETED' AND p.n>0 AND p.balance>0
        AND NOT (p.settled AND p.documented AND p.balance<=1000)
      UNION ALL
      SELECT p.id,p.sheet,p.folio,d.id,NULL,plan.expected-$1::date,
        CASE WHEN plan.expected IS NULL THEN 'plan_undated'
             WHEN plan.expected<$1::date THEN 'plan_overdue' ELSE 'plan_soon' END,
        NULL,plan.num,plan.amount,plan.expected::text
      FROM summary p
      CROSS JOIN LATERAL (
        SELECT n::int AS num,(entry->>'expected_date')::date AS expected,(entry->>'amount')::bigint AS amount
        FROM jsonb_array_elements(p.payment_plan) WITH ORDINALITY a(entry,n)
      ) plan
      LEFT JOIN invoices d ON d.project_id=p.id AND d.installment_number=plan.num AND d.status<>'CANCELLED'
      WHERE p.status IN ('PENDING','COMPLETED') AND d.sii_number IS NULL
        AND p.balance>0 AND NOT (p.settled AND p.balance<=1000)
        AND (plan.expected IS NULL OR plan.expected<=$1::date+7)
        AND NOT (p.status='COMPLETED' AND p.n=0 AND plan.expected IS NULL AND jsonb_array_length(p.payment_plan)=1)
    `
    : '';
  const extra = detailed
    ? ', NULL::int AS installment, NULL::bigint AS amount, NULL::text AS expected_date'
    : '';
  const accountAlerts = accounts
    ? `
      UNION ALL
      SELECT d.id,NULL,NULL,NULL,NULL,d.due_date-$1::date,
         CASE WHEN d.due_date<$1::date THEN 'account_overdue'
              WHEN d.due_date=$1::date THEN 'account_today' ELSE 'account_soon' END,
         jsonb_build_object('period',d.period,'service_type',d.service_type,'provider',d.provider,
          'account_number',d.account_number,'recurrence',d.recurrence,'due_date',d.due_date,'amount',d.amount) ${extra}
      FROM debts d WHERE NOT d.is_paid AND d.due_date<=$1::date+7
      UNION ALL
      SELECT d.id,NULL,NULL,NULL,NULL,NULL,'account_missing',
         jsonb_build_object('period',d.period,'service_type',d.service_type,'provider',d.provider,
          'account_number',d.account_number,'recurrence',d.recurrence) ${extra}
      FROM (
        SELECT DISTINCT ON (service_type,provider_key,account_key) * FROM monthly
        ORDER BY service_type,provider_key,account_key,period DESC,due_date DESC,created_at DESC,id
      ) d WHERE d.period<>to_char($1::date,'YYYY-MM')
    `
    : '';
  const monthly = accounts
    ? `, monthly AS (
        SELECT id, service_type, provider,account_number,recurrence,period,due_date,created_at,
            lower(nullif(btrim(regexp_replace(provider,'[[:space:]]+',' ','g')),'')) AS provider_key,
            nullif(btrim(regexp_replace(account_number,'[[:space:]]+',' ','g')),'') AS account_key
        FROM debts WHERE recurrence='MONTHLY' AND period IN (
           to_char($1::date,'YYYY-MM'),to_char($1::date - interval '1 month','YYYY-MM'))
    )`
    : '';
  // Civil dates are compared in PostgreSQL without the host's clock or time zone.
  return db.query(
    `
      WITH issued AS (
        SELECT project_id,id,sii_number,due_date,status,total_amount,installment_number,purchase_order_number,
          coalesce(lower(pdf_path) LIKE '%.pdf',false) AS has_pdf
        FROM invoices WHERE sii_number IS NOT NULL AND status <> 'CANCELLED'
      ), summary AS (
        SELECT p.id,p.sheet,p.status,p.payment_plan,
          concat(p.sheet, CASE WHEN p.additional_number=0 THEN '' ELSE '-'||p.additional_number END) AS folio,
          count(i.id) AS n, coalesce(bool_and(i.status='PAID'),false) AS settled,
          bool_and(i.has_pdf) AS documented,
          round(p.total_net*1.19)::bigint - coalesce(sum(i.total_amount),0) AS balance
        FROM projects p LEFT JOIN issued i ON i.project_id=p.id GROUP BY p.id
      ) ${monthly}
      SELECT p.id,p.sheet,p.folio AS commercial_sheet,i.id AS invoice_id,i.sii_number,i.due_date-$1::date AS days,
        CASE WHEN i.due_date<$1::date THEN 'overdue' WHEN i.due_date=$1::date THEN 'today' ELSE 'soon' END AS kind
        ${accounts ? ',NULL::jsonb AS account' : ''}
        ${detailed ? ',i.installment_number AS installment,i.total_amount::float8 AS amount,i.due_date::text AS expected_date' : ''}
      FROM issued i JOIN summary p ON p.id=i.project_id
      WHERE i.status='PENDING' AND i.due_date <= $1::date + 7
      UNION ALL
      SELECT p.id,p.sheet,p.folio,NULL,NULL,NULL,
        CASE WHEN p.n=0 THEN 'unbilled' WHEN p.balance<>0 AND $2 THEN 'adjustable' ELSE 'settled' END
        ${accounts ? ',NULL::jsonb' : ''}
        ${detailed ? ',NULL,p.balance,NULL' : ''}
      FROM summary p WHERE p.status='COMPLETED' AND
        (p.n=0 OR (p.settled AND abs(p.balance)<=1000 AND (NOT $2 OR p.documented)))
      ${detailedAlerts}
      ${accountAlerts}
      ORDER BY days NULLS LAST,sheet,kind
    `,
    [today, detailed],
  ) as Promise<
    {
      id: string;
      sheet: number | null;
      commercial_sheet: string | null;
      account?: Partial<Debt> | null;
      invoice_id: string | null;
      sii_number: number | null;
      days: number | null;
      kind: string;
      amount?: number | null;
      installment?: number | null;
      expected_date?: string | null;
    }[]
  >;
}
