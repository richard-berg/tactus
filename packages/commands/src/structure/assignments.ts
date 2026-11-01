// `section.assign` and `recordSectionHistory()` (#31): a person's section in an ensemble is a
// time-ranged fact (#29). The two write shapes, which #33 and #35 repeat:
// - *set* (`section.assign`) is `replaceFact()` at an instant, for interactive use. It splices the
//   timeline: assignments for the key that start after `at` are deleted (C6).
// - *record history* (`recordSectionHistory()`) is `openFact()` with a given, possibly closed,
//   range, for imports and #41's generator. It must not overlap.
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
import { AssignSectionInput } from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { findEnsemble, findSection, requireOrgPerson } from './shared.ts';

const { sectionAssignment } = schema;

type Key = { orgId: string; orgPersonId: string; ensembleId: string };

/**
 * Checks that the OrgPerson and ensemble exist (`CommandNotFound`), and that the section, if any,
 * exists, is in the ensemble (`ensemble_mismatch`), and isn't retired at or before `from`
 * (`section_retired`).
 */
async function checkAssignment(
  tx: CommandTx,
  key: Key,
  sectionId: string | null,
  from: Temporal.Instant,
): Promise<void> {
  await requireOrgPerson(tx, key.orgId, key.orgPersonId);
  await findEnsemble(tx, key.orgId, key.ensembleId);
  if (sectionId === null) return;
  const target = await findSection(tx, key.orgId, sectionId);
  if (target.ensembleId !== key.ensembleId) {
    throw new CommandRejected('ensemble_mismatch', { status: 409 });
  }
  if (
    target.retiredAt !== null &&
    Temporal.Instant.compare(target.retiredAt, from) <= 0
  ) {
    throw new CommandRejected('section_retired', { status: 409 });
  }
}

/** The key's section at `at`, or `null`. */
async function sectionAt(
  tx: CommandTx,
  key: Key,
  at: Temporal.Instant,
): Promise<string | null> {
  const [row] = await tx
    .select({ sectionId: sectionAssignment.sectionId })
    .from(sectionAssignment)
    .where(
      and(
        eq(sectionAssignment.orgId, key.orgId),
        eq(sectionAssignment.orgPersonId, key.orgPersonId),
        eq(sectionAssignment.ensembleId, key.ensembleId),
        activeAt(sectionAssignment.validDuring, at),
      ),
    );
  return row?.sectionId ?? null;
}

/** The key's open assignment, read without locking. */
async function openAssignment(
  tx: CommandTx,
  key: Key,
): Promise<{ sectionId: string; from: Temporal.Instant } | undefined> {
  const rows = await tx
    .select({
      sectionId: sectionAssignment.sectionId,
      validDuring: sectionAssignment.validDuring,
    })
    .from(sectionAssignment)
    .where(
      and(
        eq(sectionAssignment.orgId, key.orgId),
        eq(sectionAssignment.orgPersonId, key.orgPersonId),
        eq(sectionAssignment.ensembleId, key.ensembleId),
      ),
    );
  const open = rows.find((row) => row.validDuring.to === null);
  return open && { sectionId: open.sectionId, from: open.validDuring.from };
}

/**
 * Makes `sectionId` the person's section in the ensemble from `at` (default: the command's instant)
 * onward, with `replaceFact()`: it closes the current assignment at `at`, deletes the key's
 * assignments that start after `at` (C6), and opens `[at, )`. `sectionId: null` only closes the
 * current assignment (`closeFact()`). Emits one `section.assigned` with the section before and
 * after. The same section as the current one changes nothing and emits nothing. `at` inside a
 * closed past assignment fails with `fact_overlap` (corrections are a later task).
 */
export async function assignSection(
  tx: CommandTx,
  ctx: HandlerContext,
  input: AssignSectionInput,
): Promise<{ changed: boolean; sectionAssignmentId: string | null }> {
  const key: Key = {
    orgId: tenantOf(ctx),
    orgPersonId: input.orgPersonId,
    ensembleId: input.ensembleId,
  };
  const at = truncateInstant(
    input.at === undefined ? ctx.now : Temporal.Instant.from(input.at),
  );
  await checkAssignment(tx, key, input.sectionId, at);
  // The fact helpers lock the key's rows, which assigns a transaction ID, so a no-op is found
  // first: invariant 41 would refuse a write-free lock without an event.
  const open = await openAssignment(tx, key);
  const unchanged =
    input.sectionId === null
      ? open === undefined
      : open?.sectionId === input.sectionId &&
        Temporal.Instant.compare(open.from, at) < 0;
  if (unchanged) return { changed: false, sectionAssignmentId: null };
  const fromSectionId = await sectionAt(tx, key, at);
  let sectionAssignmentId: string | null = null;
  let changed: boolean;
  if (input.sectionId === null) {
    const closed = await closeFact(tx, sectionAssignment, { key, at });
    changed = closed.closedId !== null || closed.deletedIds.length > 0;
  } else {
    sectionAssignmentId = uuidv7(ctx.clock);
    const replaced = await replaceFact(tx, sectionAssignment, {
      key,
      at,
      id: sectionAssignmentId,
      values: { sectionId: input.sectionId },
    });
    changed = replaced.changed;
  }
  // Only when a concurrent command made the same change first. The rows are locked by then, so
  // runCommand() refuses with CommandWithoutEventError and the caller can retry.
  if (!changed) return { changed: false, sectionAssignmentId: null };
  await tx.emit({
    type: 'section.assigned',
    orgPersonId: key.orgPersonId,
    ensembleId: key.ensembleId,
    fromSectionId,
    toSectionId: input.sectionId,
    at: at.toString(),
  });
  return { changed: true, sectionAssignmentId };
}

export const assignSectionCommand = defineCommand({
  type: 'section.assign',
  scope: 'org',
  input: AssignSectionInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: assignSection,
});

export interface RecordSectionHistoryInput {
  orgPersonId: string;
  ensembleId: string;
  sectionId: string;
  /** Such as `seasonRange()` of an imported season. */
  validDuring: InstantRange;
}

/**
 * Inserts an assignment with the given, possibly closed, range (`openFact()`), for imports (#56) and
 * #41's generator; there's no command. It checks what `section.assign` checks, with `from` as the
 * instant. An overlap with the key's other assignments fails with `23P01`, which `runCommand()`
 * reports as `fact_overlap`. Emits `section.assigned` with `at = validDuring.from`.
 */
export async function recordSectionHistory(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RecordSectionHistoryInput,
): Promise<{ sectionAssignmentId: string }> {
  const key: Key = {
    orgId: tenantOf(ctx),
    orgPersonId: input.orgPersonId,
    ensembleId: input.ensembleId,
  };
  const from = truncateInstant(input.validDuring.from);
  await checkAssignment(tx, key, input.sectionId, from);
  const sectionAssignmentId = uuidv7(ctx.clock);
  await openFact(tx, sectionAssignment, {
    ...key,
    id: sectionAssignmentId,
    sectionId: input.sectionId,
    validDuring: input.validDuring,
  });
  await tx.emit({
    type: 'section.assigned',
    orgPersonId: key.orgPersonId,
    ensembleId: key.ensembleId,
    fromSectionId: null,
    toSectionId: input.sectionId,
    at: from.toString(),
  });
  return { sectionAssignmentId };
}
