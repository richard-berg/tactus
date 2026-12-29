import { schema, truncateInstant, uuidv7 } from '@tactus/db';
import { MAIL_ALLOWLIST_LIMIT, normalizeAddress } from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { administerOrg } from '../permissions/directory.ts';
import { replayScheduledRunCommand } from './replay.ts';

export * from './replay.ts';

const { mailAllowlistEntry: entry } = schema;

export const AddMailAllowlistEntryInput = z.object({
  address: z.string().trim().pipe(z.email().max(254)),
  note: z.string().max(200).optional(),
});
export type AddMailAllowlistEntryInput = z.infer<
  typeof AddMailAllowlistEntryInput
>;

export async function addMailAllowlistEntry(
  tx: CommandTx,
  ctx: HandlerContext,
  input: AddMailAllowlistEntryInput,
) {
  const orgId = tenantOf(ctx);
  const address = normalizeAddress(input.address);

  // Serialize the check and insert even on an empty list. Unlike a row lock, the advisory
  // lock doesn't assign a transaction ID on a duplicate (runCommand's no-write check).
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('mail_allowlist:' || ${orgId}::uuid::text, 0))`,
  );
  const entries = await tx.select().from(entry).where(eq(entry.orgId, orgId));
  const existing = entries.find((row) => row.address === address);
  if (existing) return { created: false, entry: existing };
  if (entries.length >= MAIL_ALLOWLIST_LIMIT)
    throw new CommandRejected('mail_allowlist_full', { status: 409 });

  const row = {
    orgId,
    id: uuidv7(ctx.clock),
    address,
    note: input.note ?? null,
    createdAt: truncateInstant(ctx.now),
  };
  await tx.insert(entry).values(row);
  await tx.emit({ type: 'mail_allowlist_entry.added', entryId: row.id });
  return { created: true, entry: row };
}

export const addMailAllowlistEntryCommand = defineCommand({
  type: 'mail_allowlist.add_entry',
  scope: 'org',
  input: AddMailAllowlistEntryInput,
  authorize: administerOrg,
  handler: addMailAllowlistEntry,
});

export const RemoveMailAllowlistEntryInput = z.object({ entryId: z.uuid() });
export type RemoveMailAllowlistEntryInput = z.infer<
  typeof RemoveMailAllowlistEntryInput
>;

export async function removeMailAllowlistEntry(
  tx: CommandTx,
  ctx: HandlerContext,
  { entryId }: RemoveMailAllowlistEntryInput,
) {
  const orgId = tenantOf(ctx);
  const [deleted] = await tx
    .delete(entry)
    .where(and(eq(entry.orgId, orgId), eq(entry.id, entryId)))
    .returning({ id: entry.id });
  if (!deleted) throw new CommandNotFound();
  await tx.emit({ type: 'mail_allowlist_entry.removed', entryId: deleted.id });
}

export const removeMailAllowlistEntryCommand = defineCommand({
  type: 'mail_allowlist.remove_entry',
  scope: 'org',
  input: RemoveMailAllowlistEntryInput,
  authorize: administerOrg,
  handler: removeMailAllowlistEntry,
});

export const evaluationCommands = [
  replayScheduledRunCommand,
  addMailAllowlistEntryCommand,
  removeMailAllowlistEntryCommand,
] as const;
