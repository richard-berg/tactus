// `audition.create`, `audition.update`, and `audition.set_stage` (#36). One audition per
// (org_person, ensemble, season) (decision 1); its stage history is the audit log. `audition_notes`
// is `sensitive`: no event, rejection, or error raised here carries it, and a unique violation (whose
// Drizzle error would quote the insert's parameters) becomes a plain `audition_exists`.
import { Temporal } from '@tactus/clock';
import { schema, truncateInstant, uuidv7 } from '@tactus/db';
import {
  AUDITION_FIELDS,
  CreateAuditionInput,
  SetAuditionStageInput,
  UpdateAuditionInput,
  type AuditionField,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { isUniqueViolation } from '../pg-error.ts';
import { requireSeason } from '../schedule/shared.ts';
import {
  findEnsemble,
  findSection,
  requireOrgPerson,
} from '../structure/shared.ts';
import { asAuditionCategory, findAuditionStageDef } from './stages.ts';

const { audition } = schema;

/** The tenant's audition, or `CommandNotFound`. */
async function findAudition(
  tx: CommandTx,
  orgId: string,
  auditionId: string,
): Promise<typeof audition.$inferSelect> {
  const [row] = await tx
    .select()
    .from(audition)
    .where(and(eq(audition.orgId, orgId), eq(audition.id, auditionId)));
  if (!row) throw new CommandNotFound();
  return row;
}

/** Throws `ensemble_mismatch` unless the section (`CommandNotFound` if unseen) is in the ensemble. */
async function checkVoicePart(
  tx: CommandTx,
  orgId: string,
  sectionId: string,
  ensembleId: string,
): Promise<void> {
  const section = await findSection(tx, orgId, sectionId);
  if (section.ensembleId !== ensembleId.toLowerCase()) {
    throw new CommandRejected('ensemble_mismatch', { status: 409 });
  }
}

const instantOf = (value: string | null | undefined) =>
  value == null ? null : truncateInstant(Temporal.Instant.from(value));

/**
 * Inserts an audition and emits `audition.created` with its IDs, voice part, and stage. A second
 * audition for the person, ensemble, and season is `audition_exists` (the unique index decides); a
 * voice part in another ensemble is `ensemble_mismatch`. Returns `{ auditionId }`.
 */
export async function createAudition(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateAuditionInput,
): Promise<{ auditionId: string }> {
  const orgId = tenantOf(ctx);
  await requireOrgPerson(tx, orgId, input.orgPersonId);
  await findEnsemble(tx, orgId, input.ensembleId);
  await requireSeason(tx, orgId, input.seasonId);
  const sectionId = input.sectionId ?? null;
  if (sectionId !== null) {
    await checkVoicePart(tx, orgId, sectionId, input.ensembleId);
  }
  const stage = await findAuditionStageDef(
    tx,
    orgId,
    input.auditionStageDefId,
    'share',
  );
  const auditionId = uuidv7(ctx.clock);
  try {
    await tx.insert(audition).values({
      orgId,
      id: auditionId,
      orgPersonId: input.orgPersonId,
      ensembleId: input.ensembleId,
      seasonId: input.seasonId,
      auditionStageDefId: stage.id,
      sectionId,
      inquiredAt: instantOf(input.inquiredAt),
      scheduledAt: instantOf(input.scheduledAt),
      auditionNotes: input.auditionNotes ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error, 'audition_key')) {
      throw new CommandRejected('audition_exists', { status: 409 });
    }
    throw error;
  }
  await tx.emit({
    type: 'audition.created',
    auditionId,
    orgPersonId: input.orgPersonId,
    ensembleId: input.ensembleId,
    seasonId: input.seasonId,
    sectionId,
    stage: {
      auditionStageDefId: stage.id,
      category: asAuditionCategory(stage.category),
    },
  });
  return { auditionId };
}

export const createAuditionCommand = defineCommand({
  type: 'audition.create',
  scope: 'org',
  input: CreateAuditionInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createAudition,
});

const sameInstant = (a: Temporal.Instant | null, b: Temporal.Instant | null) =>
  a === null || b === null ? a === b : a.equals(b);

/**
 * Changes an audition's voice part, dates, or notes, only where they differ (`null` clears), and
 * emits `audition.changed` with the column names, which may include `audition_notes` but never its
 * value. A voice part in another ensemble is `ensemble_mismatch`. The stage changes only through
 * `audition.set_stage`. If nothing differs it writes and emits nothing.
 */
export async function updateAudition(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateAuditionInput,
): Promise<{ changed: AuditionField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findAudition(tx, orgId, input.auditionId);
  const set: PgUpdateSetSource<typeof audition> = {};
  const names = new Set<AuditionField>();
  const sectionId =
    input.sectionId === null ? null : input.sectionId?.toLowerCase();
  if (sectionId !== undefined && sectionId !== current.sectionId) {
    if (sectionId !== null) {
      await checkVoicePart(tx, orgId, sectionId, current.ensembleId);
    }
    set.sectionId = sectionId;
    names.add('section_id');
  }
  if (input.inquiredAt !== undefined) {
    const inquiredAt = instantOf(input.inquiredAt);
    if (!sameInstant(inquiredAt, current.inquiredAt)) {
      set.inquiredAt = inquiredAt;
      names.add('inquired_at');
    }
  }
  if (input.scheduledAt !== undefined) {
    const scheduledAt = instantOf(input.scheduledAt);
    if (!sameInstant(scheduledAt, current.scheduledAt)) {
      set.scheduledAt = scheduledAt;
      names.add('scheduled_at');
    }
  }
  if (
    input.auditionNotes !== undefined &&
    input.auditionNotes !== current.auditionNotes
  ) {
    set.auditionNotes = input.auditionNotes;
    names.add('audition_notes');
  }
  const changed = AUDITION_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  await tx
    .update(audition)
    .set(set)
    .where(and(eq(audition.orgId, orgId), eq(audition.id, current.id)));
  await tx.emit({
    type: 'audition.changed',
    auditionId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updateAuditionCommand = defineCommand({
  type: 'audition.update',
  scope: 'org',
  input: UpdateAuditionInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateAudition,
});

/**
 * Moves an audition to another stage and emits `audition.stage_changed` with both stages and their
 * categories. Any move is allowed: a person who re-inquires moves back (decision 1). The same stage is
 * a no-op.
 */
export async function setAuditionStage(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetAuditionStageInput,
): Promise<{ changed: boolean }> {
  const orgId = tenantOf(ctx);
  // Serialize before reading the current stage. A row lock would assign a transaction ID
  // even if the previous move made this a no-op (invariant 41). The last UUID byte limits
  // a single-transaction seed to 256 advisory locks per org, regardless of audition count.
  const bucket = input.auditionId.slice(-2).toLowerCase();
  const key = `tactus.audition.stage:${orgId.toLowerCase()}:${bucket}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
  );
  const current = await findAudition(tx, orgId, input.auditionId);
  if (current.auditionStageDefId === input.auditionStageDefId.toLowerCase()) {
    return { changed: false };
  }
  const to = await findAuditionStageDef(
    tx,
    orgId,
    input.auditionStageDefId,
    'share',
  );
  const from = await findAuditionStageDef(
    tx,
    orgId,
    current.auditionStageDefId,
  );
  await tx
    .update(audition)
    .set({ auditionStageDefId: to.id })
    .where(and(eq(audition.orgId, orgId), eq(audition.id, current.id)));
  await tx.emit({
    type: 'audition.stage_changed',
    auditionId: current.id,
    orgPersonId: current.orgPersonId,
    from: {
      auditionStageDefId: from.id,
      category: asAuditionCategory(from.category),
    },
    to: {
      auditionStageDefId: to.id,
      category: asAuditionCategory(to.category),
    },
  });
  return { changed: true };
}

export const setAuditionStageCommand = defineCommand({
  type: 'audition.set_stage',
  scope: 'org',
  input: SetAuditionStageInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: setAuditionStage,
});
