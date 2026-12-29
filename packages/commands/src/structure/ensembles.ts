// `ensemble.create` and `ensemble.update` (#31).
import { schema, uuidv7 } from '@tactus/db';
import {
  CreateEnsembleInput,
  ENSEMBLE_FIELDS,
  UpdateEnsembleInput,
  type EnsembleField,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { administerOrg } from '../permissions/directory.ts';
import { tenantOf } from '../people/profile.ts';
import { rejectTakenName } from './shared.ts';

const { ensemble } = schema;

// Lock the org's choice, which can move between rows. Readers may discover
// a stale occurrence and do nothing, so they cannot lock rows (invariant 41).
export async function lockDefaultEnsemble(
  tx: CommandTx,
  orgId: string,
  mode: 'shared' | 'exclusive',
) {
  const key = 'tactus.ensemble.default:' + orgId.toLowerCase();
  await tx.execute(
    mode === 'shared'
      ? sql`select pg_advisory_xact_lock_shared(hashtextextended(${key}::text, 0))`
      : sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
}

/** The caller holds the default lock from before its first read through both writes. */
async function clearDefault(
  tx: CommandTx,
  orgId: string,
  except?: string,
): Promise<string | null> {
  const [current] = await tx
    .select({ id: ensemble.id })
    .from(ensemble)
    .where(and(eq(ensemble.orgId, orgId), eq(ensemble.isDefault, true)))
    .for('update');
  if (!current || current.id === except) return null;
  await tx
    .update(ensemble)
    .set({ isDefault: false })
    .where(and(eq(ensemble.orgId, orgId), eq(ensemble.id, current.id)));
  return current.id;
}

/**
 * Inserts an ensemble and emits `ensemble.defined`. The org's first ensemble is the default whatever
 * `isDefault` says; `isDefault: true` makes it the default, clearing the previous one. A taken name is
 * `CommandRejected('name_taken')`.
 */
export async function createEnsemble(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateEnsembleInput,
): Promise<{ ensembleId: string }> {
  const orgId = tenantOf(ctx);
  const ensembleId = uuidv7(ctx.clock);
  // Even a non-default request must first determine whether it is the org's first ensemble.
  await lockDefaultEnsemble(tx, orgId, 'exclusive');
  const [existing] = await tx
    .select({ id: ensemble.id })
    .from(ensemble)
    .where(eq(ensemble.orgId, orgId))
    .limit(1);
  const isDefault = existing === undefined || input.isDefault === true;
  const previousDefaultId = isDefault ? await clearDefault(tx, orgId) : null;
  await rejectTakenName('ensemble_name_idx', () =>
    tx
      .insert(ensemble)
      .values({ orgId, id: ensembleId, name: input.name, isDefault }),
  );
  await tx.emit({
    type: 'ensemble.defined',
    ensembleId,
    name: input.name,
    isDefault,
    previousDefaultId,
  });
  return { ensembleId };
}

export const createEnsembleCommand = defineCommand({
  type: 'ensemble.create',
  scope: 'org',
  input: CreateEnsembleInput,
  system: ['seed.synthetic'],
  authorize: administerOrg,
  handler: createEnsemble,
});

/**
 * Renames an ensemble or makes it the default (clearing the previous one), and emits
 * `ensemble.changed` with the fields that changed. Unsetting the default is
 * `CommandRejected('default_required')`: make another ensemble the default instead. If nothing
 * differs it writes and emits nothing. An ID the tenant can't see is `CommandNotFound`.
 */
export async function updateEnsemble(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateEnsembleInput,
): Promise<{ changed: EnsembleField[] }> {
  const orgId = tenantOf(ctx);
  // Wait before deciding whether a switch to this ensemble is still needed.
  if (input.isDefault === true)
    await lockDefaultEnsemble(tx, orgId, 'exclusive');
  const where = and(
    eq(ensemble.orgId, orgId),
    eq(ensemble.id, input.ensembleId),
  );
  const [current] = await tx.select().from(ensemble).where(where);
  if (!current) throw new CommandNotFound();
  if (input.isDefault === false && current.isDefault) {
    throw new CommandRejected('default_required', { status: 409 });
  }
  const names = new Set<EnsembleField>();
  if (input.name !== undefined && input.name !== current.name) {
    names.add('name');
  }
  if (input.isDefault === true && !current.isDefault) names.add('is_default');
  const changed = ENSEMBLE_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  const previousDefaultId = names.has('is_default')
    ? await clearDefault(tx, orgId, current.id)
    : null;
  await rejectTakenName('ensemble_name_idx', () =>
    tx
      .update(ensemble)
      .set({
        ...(names.has('name') ? { name: input.name } : {}),
        ...(names.has('is_default') ? { isDefault: true } : {}),
      })
      .where(where),
  );
  await tx.emit({
    type: 'ensemble.changed',
    ensembleId: current.id,
    changedFields: changed,
    previousDefaultId,
  });
  return { changed };
}

export const updateEnsembleCommand = defineCommand({
  type: 'ensemble.update',
  scope: 'org',
  input: UpdateEnsembleInput,
  authorize: administerOrg,
  handler: updateEnsemble,
});
