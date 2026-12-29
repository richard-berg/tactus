// `roster.set_state` and `recordRosterHistory()` (#33): a person's roster state in a production is a
// time-ranged fact (#29, ADR-022), written in #31's two shapes:
// - *set* (`roster.set_state`) is `replaceFact()` at an instant. It splices the timeline: entries for
//   the key that start after `at` are deleted (C6).
// - *record history* (`recordRosterHistory()`) is `openFact()` with a given, possibly closed, range,
//   for imports (#132) and #41's generator. It must not overlap.
import { Temporal } from '@tactus/clock';
import {
  activeAt,
  closeFact,
  openFact,
  replaceFact,
  schema,
  truncateInstant,
  uuidv7,
  type InstantRange,
} from '@tactus/db';
import { SetRosterStateInput, type RosterCategory } from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { prepareCorrection } from '../import/history.ts';
import { changeRosterState } from '../permissions/schedule.ts';
import { tenantOf } from '../people/profile.ts';
import { findProduction } from '../schedule/shared.ts';
import { requireOrgPerson } from '../structure/shared.ts';
import { asRosterCategory, findRosterStateDef } from './states.ts';

const { rosterEntry, rosterStateDef } = schema;

type Key = { orgId: string; orgPersonId: string; productionId: string };

/** A roster state as events carry it. */
interface StateRef {
  rosterStateDefId: string;
  category: RosterCategory;
}

async function checkAndLockEntryKey(tx: CommandTx, key: Key): Promise<void> {
  await requireOrgPerson(tx, key.orgId, key.orgPersonId);
  await findProduction(tx, key.orgId, key.productionId);

  // Serialize both writers before reading the timeline, even when no entry exists.
  // Advisory locks leave no-ops without a transaction ID (invariant 41). As for RSVPs,
  // use one hash byte so a single-transaction seed holds at most 256 locks per org.
  const namespace = `tactus.roster_entry:${key.orgId.toLowerCase()}`;
  const pair = `${key.orgPersonId}:${key.productionId}`.toLowerCase();
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtext(${namespace}::text), hashtext(${pair}::text) & 255)
  `);
}

/** A category change can commit while the first entry waits for this lock. */
async function lockRosterState(
  tx: CommandTx,
  orgId: string,
  rosterStateDefId: string,
): Promise<StateRef> {
  const def = await findRosterStateDef(tx, orgId, rosterStateDefId, 'share');
  return { rosterStateDefId, category: asRosterCategory(def.category) };
}

const keyWhere = (key: Key) =>
  and(
    eq(rosterEntry.orgId, key.orgId),
    eq(rosterEntry.orgPersonId, key.orgPersonId),
    eq(rosterEntry.productionId, key.productionId),
  );

/** The key's state at `at`, or `null`. */
async function stateAt(
  tx: CommandTx,
  key: Key,
  at: Temporal.Instant,
): Promise<StateRef | null> {
  const [row] = await tx
    .select({
      rosterStateDefId: rosterEntry.rosterStateDefId,
      category: rosterStateDef.category,
    })
    .from(rosterEntry)
    .innerJoin(
      rosterStateDef,
      and(
        eq(rosterStateDef.orgId, rosterEntry.orgId),
        eq(rosterStateDef.id, rosterEntry.rosterStateDefId),
      ),
    )
    .where(and(keyWhere(key), activeAt(rosterEntry.validDuring, at)));
  return row
    ? {
        rosterStateDefId: row.rosterStateDefId,
        category: asRosterCategory(row.category),
      }
    : null;
}

/** The key's open entry, read without taking a row lock. */
async function openEntry(
  tx: CommandTx,
  key: Key,
): Promise<{ rosterStateDefId: string; from: Temporal.Instant } | undefined> {
  const rows = await tx
    .select({
      rosterStateDefId: rosterEntry.rosterStateDefId,
      validDuring: rosterEntry.validDuring,
    })
    .from(rosterEntry)
    .where(keyWhere(key));
  const open = rows.find((row) => row.validDuring.to === null);
  return (
    open && {
      rosterStateDefId: open.rosterStateDefId,
      from: open.validDuring.from,
    }
  );
}

/**
 * Makes `rosterStateDefId` the person's roster state in the production from `at` (default: the
 * command's instant) onward, with `replaceFact()`: it closes the current entry at `at`, deletes the
 * key's entries that start after `at` (C6), and opens `[at, )`. `null` only closes the current entry
 * (`closeFact()`). Emits one `roster_entry.state_changed` with the state at `at` before and after. The
 * same state as the current one changes nothing and emits nothing. `at` inside a closed entry fails
 * with `fact_overlap` (corrections are a later task). The state row is locked `FOR SHARE`, so its
 * category can't change underneath (decision 7).
 */
export async function setRosterState(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetRosterStateInput,
): Promise<{ changed: boolean; rosterEntryId: string | null }> {
  const key: Key = {
    orgId: tenantOf(ctx),
    orgPersonId: input.orgPersonId,
    productionId: input.productionId,
  };
  const at = truncateInstant(
    input.at === undefined ? ctx.now : Temporal.Instant.from(input.at),
  );
  await checkAndLockEntryKey(tx, key);
  // Check for a no-op before taking any row locks (invariant 41).
  const open = await openEntry(tx, key);
  // Match PostgreSQL's lowercase UUIDs both here and in replaceFact().
  const rosterStateDefId = input.rosterStateDefId?.toLowerCase() ?? null;
  const unchanged =
    rosterStateDefId === null
      ? open === undefined
      : open?.rosterStateDefId === rosterStateDefId &&
        Temporal.Instant.compare(open.from, at) <= 0;
  if (unchanged) return { changed: false, rosterEntryId: null };
  const from = await stateAt(tx, key, at);
  const to =
    rosterStateDefId === null
      ? null
      : await lockRosterState(tx, key.orgId, rosterStateDefId);
  let rosterEntryId: string | null = null;
  let changed: boolean;
  if (to === null) {
    const closed = await closeFact(tx, rosterEntry, { key, at });
    changed = closed.closedId !== null || closed.deletedIds.length > 0;
  } else {
    rosterEntryId = uuidv7(ctx.clock);
    const replaced = await replaceFact(tx, rosterEntry, {
      key,
      at,
      id: rosterEntryId,
      values: { rosterStateDefId: to.rosterStateDefId },
    });
    changed = replaced.changed;
  }
  if (!changed) return { changed: false, rosterEntryId: null };
  await tx.emit({
    type: 'roster_entry.state_changed',
    orgPersonId: key.orgPersonId,
    productionId: key.productionId,
    from,
    to,
    at: at.toString(),
  });
  return { changed: true, rosterEntryId };
}

export const setRosterStateCommand = defineCommand({
  type: 'roster.set_state',
  scope: 'org',
  input: SetRosterStateInput,
  system: ['seed.synthetic'],
  authorize: changeRosterState,
  handler: setRosterState,
});

export interface RecordRosterHistoryInput {
  orgPersonId: string;
  productionId: string;
  rosterStateDefId: string;
  /** Such as `seasonRange()` of an imported season, open-ended (#132). */
  validDuring: InstantRange;
  /** The same person, production and state previously bound by import.commit_batch. */
  existingId?: string | undefined;
}

/**
 * Inserts a roster entry with the given, possibly closed, range (`openFact()`), for imports (#132) and
 * #41's generator; there's no command. It checks what `roster.set_state` checks. An overlap with the
 * key's other entries fails with `23P01`, which `runCommand()` reports as `fact_overlap`. Emits
 * `roster_entry.state_changed` at `validDuring.from`, from `null`.
 */
export async function recordRosterHistory(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RecordRosterHistoryInput,
): Promise<{ rosterEntryId: string; unchanged?: true }> {
  const key: Key = {
    orgId: tenantOf(ctx),
    orgPersonId: input.orgPersonId,
    productionId: input.productionId,
  };
  const from = truncateInstant(input.validDuring.from);
  await checkAndLockEntryKey(tx, key);
  const to = await lockRosterState(tx, key.orgId, input.rosterStateDefId);
  if (
    input.existingId !== undefined &&
    (await prepareCorrection(
      tx,
      ctx,
      rosterEntry,
      input.existingId,
      input.validDuring,
      eq(rosterEntry.orgPersonId, input.orgPersonId),
      eq(rosterEntry.productionId, input.productionId),
      eq(rosterEntry.rosterStateDefId, input.rosterStateDefId),
    )) === 'unchanged'
  )
    return { rosterEntryId: input.existingId, unchanged: true };
  const rosterEntryId = input.existingId ?? uuidv7(ctx.clock);
  await openFact(tx, rosterEntry, {
    ...key,
    id: rosterEntryId,
    rosterStateDefId: to.rosterStateDefId,
    validDuring: input.validDuring,
  });
  await tx.emit({
    type: 'roster_entry.state_changed',
    orgPersonId: key.orgPersonId,
    productionId: key.productionId,
    from: null,
    to,
    at: from.toString(),
  });
  return { rosterEntryId };
}
