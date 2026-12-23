import type { DataSource } from 'typeorm';
import type { Debt } from '../debts/entities/debt.entity';
import { getChileTodayString } from '../common/utils/date.util';
import { CLOSURE_TOLERANCE_CLP } from '../projects/billing';

export async function notifications(
  db: Pick<DataSource, 'query'>,
  accounts = false,
  detailed = false,
  userId?: string,
) {
  accounts ||= detailed;
  const personal = !!userId && detailed;
  const orderMissing =
    'p.requires_order AND NOT EXISTS(SELECT 1 FROM project_orders o WHERE o.project_id=p.id)';
  const ready = personal ? `AND NOT coalesce((${orderMissing}),false)` : '';
  // Allocate each outstanding peso once, first to actionable installments and
  // then to the remaining unplanned balance. Payment and document alerts are independent.
  const personalized = `
    ), balances AS (
      SELECT a.*,p.balance,
        coalesce(sum(a.amount) FILTER(WHERE a.kind LIKE 'plan_%') OVER (
          PARTITION BY a.id ORDER BY a.installment NULLS LAST ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS scheduled
      FROM alerts a LEFT JOIN summary p ON p.id=a.id
    ), actionable AS (
      SELECT id,sheet,commercial_sheet,invoice_id,sii_number,days,kind,account,installment,
        CASE WHEN kind IN ('partial','unbilled') OR kind LIKE 'plan_%'
          THEN least(amount,balance-scheduled) ELSE amount END AS amount,expected_date
      FROM balances
      WHERE (kind NOT IN ('partial','unbilled') AND kind NOT LIKE 'plan_%') OR balance>scheduled OR (kind='unbilled' AND balance=0)
    ), keyed AS (
      SELECT a.*, encode(sha256(convert_to(jsonb_build_array(a.id,a.kind,a.invoice_id,a.installment,
        a.expected_date,a.account->>'due_date', c.cycle, b.cycle)::text,'UTF8')),'hex') AS occurrence
      FROM actionable a
      LEFT JOIN alert_cycles c ON c.resource_id=CASE WHEN a.kind LIKE 'plan_%' THEN a.id ELSE coalesce(a.invoice_id,a.id) END
        AND c.family=CASE WHEN a.kind='missing_pdf' THEN 'pdf'
          WHEN a.account IS NOT NULL OR a.kind IN ('soon','today','overdue') THEN 'payment'
          ELSE 'work' END
      LEFT JOIN alert_cycles b ON b.resource_id=a.id AND b.family='billing'
        AND a.kind IN ('partial','unbilled','settled','adjustable','excess','plan_soon','plan_overdue','plan_undated')
    )
    SELECT k.*, pref.state FROM keyed k LEFT JOIN alert_preferences pref
      ON pref.occurrence=k.occurrence AND pref.user_id=$3
  `;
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
        ${
          personal
            ? `AND ${orderMissing}`
            : `AND NOT EXISTS(SELECT 1 FROM project_orders o WHERE o.project_id=p.id)
        AND NOT EXISTS(SELECT 1 FROM issued i WHERE i.project_id=p.id AND nullif(btrim(i.purchase_order_number),'') IS NOT NULL)`
        }
      ${
        personal
          ? `UNION ALL SELECT p.id,p.sheet,p.folio,i.id,i.sii_number,NULL,'link_order',NULL,i.installment_number,NULL,NULL
        FROM summary p JOIN issued i ON i.project_id=p.id
        WHERE p.status='COMPLETED' AND p.requires_order ${ready}
          AND NOT EXISTS(SELECT 1 FROM project_orders o WHERE o.project_id=p.id AND o.number=i.purchase_order_number)
        UNION ALL SELECT p.id,p.sheet,p.folio,NULL,NULL,NULL,'excess',NULL,NULL,-p.balance,NULL
        FROM summary p WHERE p.status IN ('PENDING','COMPLETED') AND p.balance < -${CLOSURE_TOLERANCE_CLP}`
          : ''
      }
      UNION ALL
      SELECT p.id,p.sheet,p.folio,NULL,NULL,NULL,'partial',NULL,NULL,p.balance,NULL
      FROM summary p WHERE p.status='COMPLETED' AND p.n>0 AND p.balance>0 ${ready}
        AND NOT (p.settled AND p.documented AND NOT p.deferred AND p.balance<=${CLOSURE_TOLERANCE_CLP})
      UNION ALL
      SELECT p.id,p.sheet,p.folio,d.id,NULL,plan.expected-$1::date,
        CASE WHEN plan.expected IS NULL THEN 'plan_undated'
             WHEN plan.expected<$1::date THEN 'plan_overdue' ELSE 'plan_soon' END,
        NULL,plan.num,least(plan.amount-d.billed,p.balance),plan.expected::text
      FROM summary p
      CROSS JOIN LATERAL (
        SELECT n::int AS num,(entry->>'expected_date')::date AS expected,(entry->>'amount')::bigint AS amount
        FROM jsonb_array_elements(p.payment_plan) WITH ORDINALITY a(entry,n)
      ) plan
      LEFT JOIN LATERAL (
        SELECT (array_agg(i.id ORDER BY i.created_at,i.id) FILTER(WHERE i.sii_number IS NULL))[1] AS id,
          coalesce(sum(i.total_amount) FILTER(WHERE i.sii_number IS NOT NULL),0) AS billed
        FROM invoices i WHERE i.project_id=p.id AND i.installment_number=plan.num AND i.status<>'CANCELLED'
      ) d ON true
      WHERE p.status IN ('PENDING','COMPLETED') AND d.billed < plan.amount ${ready}
        AND p.balance>0 AND NOT (p.settled AND NOT p.deferred AND p.balance<=${CLOSURE_TOLERANCE_CLP})
        AND (plan.expected IS NULL OR plan.expected<=$1::date+7)
        AND NOT (p.status='COMPLETED' ${personal ? '' : 'AND p.n=0'}
          AND plan.expected IS NULL AND jsonb_array_length(p.payment_plan)=1)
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
        SELECT p.id,p.sheet,p.status,p.payment_plan,p.requires_order,
          p.commercial_action, coalesce(p.commercial_action IN ('COLLECT_LATER','REVIEW'),false) AS deferred,
          concat(p.sheet, CASE WHEN p.additional_number=0 THEN '' ELSE '-'||p.additional_number END) AS folio,
          count(i.id) AS n, coalesce(bool_and(i.status='PAID'),false) AS settled,
          bool_and(i.has_pdf) AS documented,
          coalesce(p.agreed_total,round(p.total_net*1.19)::bigint) - coalesce(sum(i.total_amount),0) AS balance
        FROM projects p LEFT JOIN issued i ON i.project_id=p.id GROUP BY p.id
      ) ${monthly} ${personal ? ', alerts AS (' : ''}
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
        ((p.n=0 ${ready}) OR (p.settled AND p.commercial_action IS DISTINCT FROM 'REVIEW'
          AND NOT (p.deferred AND p.balance>0) ${
            personal
              ? `AND (p.requires_order IS NOT TRUE OR NOT EXISTS (
          SELECT 1 FROM issued t WHERE t.project_id=p.id AND NOT EXISTS (
            SELECT 1 FROM project_orders o WHERE o.project_id=p.id AND o.number=t.purchase_order_number)))`
              : ''
          } AND abs(p.balance)<=${CLOSURE_TOLERANCE_CLP} AND (NOT $2 OR p.documented)))
      ${detailedAlerts}
      ${accountAlerts}
      ${personal ? personalized : ''}
      ORDER BY days NULLS LAST,sheet,kind
    `,
    personal ? [today, detailed, userId] : [today, detailed],
  ) as Promise<
    {
      id: string;
      occurrence?: string;
      state?: string | null;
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
