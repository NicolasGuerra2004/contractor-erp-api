import type { DataSource } from 'typeorm';

// Only pre-existing invoices can be drafts now. Seed them outside the create API.
export async function legacyDraft(
  db: DataSource,
  data: {
    project_id: string;
    issue_date: string;
    due_date: string;
    net_amount: number;
    iva_amount: number;
    total_amount: number;
  },
): Promise<string> {
  const [row] = await db.query(
    `INSERT INTO invoices (project_id, issue_date, due_date, net_amount, iva_amount, total_amount)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      data.project_id,
      data.issue_date,
      data.due_date,
      data.net_amount,
      data.iva_amount,
      data.total_amount,
    ],
  );
  return row.id;
}
