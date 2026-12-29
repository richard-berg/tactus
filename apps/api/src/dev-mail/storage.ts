import type { DbExecutor } from '@tactus/db';
import { previewMailTableIsReady } from '@tactus/db/preview';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AppConfig } from '../config.ts';
import { databaseIsSyntheticOnly } from './guard.ts';

export interface Preview {
  pool: Pool;
  config: Pick<AppConfig, 'env' | 'mail'>;
}

// Login identities are independent of org membership. Never display an address
// outside the reserved fixture domain, even in an otherwise synthetic database.
export const SyntheticAddress = z
  .email()
  .regex(/@(?:[a-z0-9-]+\.)*example\.test$/i);

export class PreviewRefused extends Error {
  constructor() {
    super('Preview mail refused');
  }
}

/** Prevent inserts and lifecycle changes between the check and the guarded operation. */
export async function lockSyntheticDatabase(db: DbExecutor): Promise<void> {
  await db.execute(sql`lock table public.org in share mode`);
  if (!(await databaseIsSyntheticOnly(db))) throw new PreviewRefused();
}

export async function withPreviewMail<T>(
  { pool, config }: Preview,
  mode: 'read' | 'send',
  work: (db: DbExecutor) => Promise<T>,
): Promise<T> {
  if (config.env !== 'preview' || config.mail.provider !== 'dev')
    throw new PreviewRefused();
  return drizzle(pool).transaction(
    async (db) => {
      await lockSyntheticDatabase(db);
      // Writers serialize retention across all API instances. Readers can overlap a send.
      await db.execute(
        mode === 'send'
          ? sql`lock table tactus_dev.dev_mail_message in share row exclusive mode`
          : sql`lock table tactus_dev.dev_mail_message in access share mode`,
      );
      if (!(await previewMailTableIsReady(db)))
        throw new Error('Invalid preview mail storage');
      return work(db);
    },
    { isolationLevel: 'read committed' },
  );
}
