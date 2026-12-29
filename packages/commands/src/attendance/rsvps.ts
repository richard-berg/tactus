// `rsvp.record` and `importRsvp()` (#34). One RSVP per (person, event) (invariant 4), and the latest
// `recorded_at` wins (decision 3, invariant 34): a late offline write never overwrites a newer answer.
// A losing write changes no row, so it's kept as an `rsvp.write_superseded` event (ADR-030).
import { Temporal } from '@tactus/clock';
import { getOrgSettings, schema, truncateInstant, uuidv7 } from '@tactus/db';
import {
  RecordRsvpInput,
  resolveWrite,
  type RsvpSource,
  type RsvpValue,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { manageRsvp } from '../permissions/participation.ts';
import { tenantOf } from '../people/profile.ts';

const { event, orgPerson, rsvp } = schema;

async function rsvpTarget(
  tx: CommandTx,
  orgId: string,
  input: Pick<RecordRsvpInput, 'eventId' | 'orgPersonId'>,
) {
  const [target] = await tx
    .select({ status: event.status })
    .from(event)
    .innerJoin(
      orgPerson,
      and(eq(orgPerson.orgId, orgId), eq(orgPerson.id, input.orgPersonId)),
    )
    .where(and(eq(event.orgId, orgId), eq(event.id, input.eventId)));
  if (!target) throw new CommandNotFound();
  return target;
}

/** Only a successful insert or a locked update guarantees the row ID. */
export type CellWriteResult =
  { outcome: 'applied'; id: string } | { outcome: 'superseded' | 'unchanged' };

/** What a write did: changed the row, lost to a newer one, or repeated it exactly. */
export type WriteOutcome = CellWriteResult['outcome'];

/** `recordedAt`, or the command's instant, truncated to microseconds and clamped to no later than now. */
export function clampRecordedAt(
  ctx: HandlerContext,
  recordedAt: string | undefined,
): Temporal.Instant {
  const at =
    recordedAt === undefined ? ctx.now : Temporal.Instant.from(recordedAt);
  return truncateInstant(
    Temporal.Instant.compare(at, ctx.now) > 0 ? ctx.now : at,
  );
}

interface RsvpWrite {
  orgId: string;
  orgPersonId: string;
  eventId: string;
  value: RsvpValue;
  note: string | null;
  source: RsvpSource;
  recordedAt: Temporal.Instant;
}

type RsvpRow = typeof rsvp.$inferSelect;

/**
 * Writes an RSVP with last-writer-wins. An exact repeat (same value, note, source, and time) does
 * nothing. Otherwise the row is locked, and `resolveWrite()` decides: applied rows emit `rsvp.changed`,
 * losing writes `rsvp.write_superseded`. `mayReplace` can refuse to replace a row (an import never
 * replaces a member's or an admin's answer), which also counts as superseded. Concurrency-safe: a
 * first write inserts with `ON CONFLICT DO NOTHING`, and if another transaction inserted first, it
 * locks that row and resolves against it.
 */
async function writeRsvp(
  tx: CommandTx,
  ctx: HandlerContext,
  write: RsvpWrite,
  mayReplace: (current: RsvpRow) => boolean = () => true,
): Promise<CellWriteResult> {
  const where = and(
    eq(rsvp.orgId, write.orgId),
    eq(rsvp.orgPersonId, write.orgPersonId),
    eq(rsvp.eventId, write.eventId),
  );
  const same = (row: RsvpRow) =>
    row.value === write.value &&
    row.note === write.note &&
    row.source === write.source &&
    row.recordedAt.equals(write.recordedAt);
  const ids = { orgPersonId: write.orgPersonId, eventId: write.eventId };
  const recordedAt = write.recordedAt.toString();
  const superseded = async (): Promise<CellWriteResult> => {
    await tx.emit({
      type: 'rsvp.write_superseded',
      ...ids,
      value: write.value,
      source: write.source,
      recordedAt,
    });
    return { outcome: 'superseded' };
  };
  // Serialize before reading, even for a first answer. The next statement sees the previous
  // commit, and an exact repeat takes no row lock or transaction ID (invariant 41).
  // Limit a single-transaction seed to 256 advisory locks per org by using one hash byte.
  const namespace = `tactus.rsvp:${write.orgId.toLowerCase()}`;
  const pair = `${write.orgPersonId}:${write.eventId}`.toLowerCase();
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtext(${namespace}::text), hashtext(${pair}::text) & 255)
  `);
  const [existing] = await tx.select().from(rsvp).where(where);
  if (existing && same(existing)) return { outcome: 'unchanged' };
  if (existing && !mayReplace(existing)) return superseded();
  if (!existing) {
    const [inserted] = await tx
      .insert(rsvp)
      .values({
        orgId: write.orgId,
        id: uuidv7(ctx.clock),
        ...ids,
        value: write.value,
        note: write.note,
        source: write.source,
        recordedAt: write.recordedAt,
        answerChangedAt: write.recordedAt,
        answerImported: write.source === 'import',
      })
      .onConflictDoNothing()
      .returning({ id: rsvp.id });
    if (inserted) {
      await tx.emit({
        type: 'rsvp.changed',
        ...ids,
        from: null,
        to: write.value,
        source: write.source,
        recordedAt,
      });
      return { outcome: 'applied', id: inserted.id };
    }
  }
  const [current] = await tx.select().from(rsvp).where(where).for('update');
  if (!current) throw new Error('rsvp: the row vanished while locking it');
  if (!mayReplace(current)) return superseded();
  if (resolveWrite(current, write) === 'superseded') return superseded();
  // A later save still wins and moves the visibility cutoff, even if only the note changed.
  // For scoring keep the answer's time and import status until the value itself changes.
  const sameValue = current.value === write.value;
  await tx
    .update(rsvp)
    .set({
      value: write.value,
      note: write.note,
      source: write.source,
      recordedAt: write.recordedAt,
      answerChangedAt: sameValue
        ? (current.answerChangedAt ?? current.recordedAt)
        : write.recordedAt,
      answerImported: sameValue
        ? (current.answerImported ?? current.source === 'import')
        : write.source === 'import',
    })
    .where(where);
  await tx.emit({
    type: 'rsvp.changed',
    ...ids,
    from: current.value as RsvpValue,
    to: write.value,
    source: write.source,
    recordedAt,
  });
  return { outcome: 'applied', id: current.id };
}

/**
 * Records a person's RSVP to an event. `source` is `self` (default), `admin`, or `automation`.
 * `recordedAt` defaults to the command's instant and is clamped to it. A cancelled event is
 * `event_cancelled`; `partial` or `virtual` while the org hasn't enabled it is `rsvp_value_disabled`.
 * Another org's person or event is `CommandNotFound`.
 */
export async function recordRsvp(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RecordRsvpInput,
): Promise<{ outcome: WriteOutcome }> {
  const orgId = tenantOf(ctx);
  const target = await rsvpTarget(tx, orgId, input);
  if (target.status === 'cancelled') {
    throw new CommandRejected('event_cancelled', { status: 409 });
  }
  if (input.value === 'partial' || input.value === 'virtual') {
    const settings = await getOrgSettings(tx);
    const enabled =
      input.value === 'partial'
        ? settings.rsvpPartialEnabled
        : settings.rsvpVirtualEnabled;
    if (!enabled) {
      throw new CommandRejected('rsvp_value_disabled', { status: 409 });
    }
  }
  const { outcome } = await writeRsvp(tx, ctx, {
    orgId,
    orgPersonId: input.orgPersonId,
    eventId: input.eventId,
    value: input.value,
    note: input.note ?? null,
    source: input.source ?? 'self',
    recordedAt: clampRecordedAt(ctx, input.recordedAt),
  });
  return { outcome };
}

export const recordRsvpCommand = defineCommand({
  type: 'rsvp.record',
  scope: 'org',
  input: RecordRsvpInput,
  system: ['seed.synthetic'],
  authorize: manageRsvp,
  handler: recordRsvp,
});

export interface ImportRsvpInput {
  orgPersonId: string;
  eventId: string;
  value: RsvpValue;
  note?: string | null;
}

/**
 * Writes an imported RSVP (#51, #132): `source = 'import'`, `recorded_at` = the command's instant (X1).
 * It skips the cancelled-event and org-setting checks (#56 enables Partial when it maps CG's 0.5),
 * and never replaces a `self`, `admin`, or `automation` RSVP: that write is superseded. A member's
 * later answer replaces an imported one.
 */
export async function importRsvp(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ImportRsvpInput,
): Promise<{ outcome: WriteOutcome }> {
  const { outcome } = await importRsvpCell(tx, ctx, input);
  return { outcome };
}

/** The grid writer also needs the persisted row's ID for applied writes. */
export async function importRsvpCell(
  tx: CommandTx,
  ctx: HandlerContext,
  input: ImportRsvpInput,
): Promise<CellWriteResult> {
  const orgId = tenantOf(ctx);
  await rsvpTarget(tx, orgId, input);
  return writeRsvp(
    tx,
    ctx,
    {
      orgId,
      orgPersonId: input.orgPersonId,
      eventId: input.eventId,
      value: input.value,
      note: input.note ?? null,
      source: 'import',
      recordedAt: truncateInstant(ctx.now),
    },
    (current) => current.source === 'import',
  );
}
