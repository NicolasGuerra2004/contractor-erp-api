import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';

export type CreationContext = { actor: string; key?: string };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function keyHash(key: string) {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(key))
    throw new BadRequestException('Idempotency-Key inválida.');
  return sha(key);
}

// A folio or SII match alone cannot confirm which request created the record.
export async function matchesReceipt(
  manager: EntityManager,
  actor: string,
  operation: 'projects' | 'invoices',
  key: string,
  id?: string,
) {
  const [row] = (await manager.query(
    'SELECT record_id FROM creation_receipts WHERE actor_id=$1 AND operation=$2 AND key_hash=$3',
    [actor, operation, keyHash(key)],
  )) as { record_id: string }[];
  return !!row && row.record_id === id;
}

// On creation a nullable optional field and an omitted one both store NULL.
// Keep zero, false and the order of budget lines and installments.
export function contentHash(value: object) {
  return sha(
    JSON.stringify(value, (_key, item: unknown) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      return Object.fromEntries(
        Object.entries(item)
          .filter(([, value]) => value !== null)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
    }),
  );
}

export function duplicate(
  message: string,
  row: { id: string; version?: number },
) {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    message,
    existing: { id: row.id, version: row.version },
  });
}

export async function createOnce<T extends { id: string }>(
  manager: EntityManager,
  ctx: CreationContext | undefined,
  operation: 'projects' | 'invoices',
  prepare: () => object,
  load: (id: string) => Promise<T | null>,
  insert: () => Promise<T>,
): Promise<T> {
  if (ctx?.key === undefined) {
    prepare();
    return insert();
  }
  const scope = [ctx.actor, operation, keyHash(ctx.key)];
  // Serialize only this operation across all API instances. Rollback also releases the lock.
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    scope.join(':'),
  ]);
  const [receipt] = (await manager.query(
    'SELECT record_id,content_hash FROM creation_receipts WHERE actor_id=$1 AND operation=$2 AND key_hash=$3',
    scope,
  )) as { record_id: string; content_hash: string }[];
  const conflict = () =>
    new ConflictException({
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'La clave ya corresponde a otros datos.',
    });
  let hash: string;
  try {
    hash = contentHash(prepare());
  } catch (error) {
    // The original request passed these domain checks. A changed, inconsistent
    // total must not turn a reused key into a new operation.
    if (receipt && error instanceof BadRequestException) throw conflict();
    throw error;
  }
  if (receipt) {
    if (receipt.content_hash !== hash) throw conflict();
    const row = await load(receipt.record_id);
    if (!row)
      throw new ConflictException({
        code: 'RECORD_DELETED',
        message:
          'El registro original fue eliminado. Revisa antes de crear otro.',
      });
    return row;
  }
  const row = await insert();
  await manager.query(
    'INSERT INTO creation_receipts(actor_id,operation,key_hash,content_hash,record_id) VALUES ($1,$2,$3,$4,$5)',
    [...scope, hash, row.id],
  );
  return row;
}
