// `section.create` and `section.update` (#31). Sections are definitions, not facts: a change keeps
// its history in the audit log only, and renaming a section doesn't change who was in it.
import { schema, sectionSubtree, uuidv7 } from '@tactus/db';
import {
  CreateSectionInput,
  SECTION_FIELDS,
  UpdateSectionInput,
  type SectionField,
} from '@tactus/domain';
import { and, eq, isNull, max, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import {
  findEnsemble,
  findSection,
  lockEnsemble,
  rejectTakenName,
} from './shared.ts';

const { section } = schema;

const ensembleMismatch = () =>
  new CommandRejected('ensemble_mismatch', { status: 409 });

/**
 * Inserts a section and emits `section.defined`. A parent must be in the same ensemble
 * (`ensemble_mismatch`). `sortOrder` defaults to one past the last sibling's. A name taken in the
 * ensemble is `name_taken`; an ensemble or parent the tenant can't see is `CommandNotFound`.
 */
export async function createSection(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateSectionInput,
): Promise<{ sectionId: string }> {
  const orgId = tenantOf(ctx);
  await findEnsemble(tx, orgId, input.ensembleId);
  const parentSectionId = input.parentSectionId ?? null;
  if (parentSectionId !== null) {
    const parent = await findSection(tx, orgId, parentSectionId);
    if (parent.ensembleId !== input.ensembleId) throw ensembleMismatch();
  }
  let sortOrder = input.sortOrder;
  if (sortOrder === undefined) {
    const [last] = await tx
      .select({ sortOrder: max(section.sortOrder) })
      .from(section)
      .where(
        and(
          eq(section.orgId, orgId),
          eq(section.ensembleId, input.ensembleId),
          parentSectionId === null
            ? isNull(section.parentSectionId)
            : eq(section.parentSectionId, parentSectionId),
        ),
      );
    sortOrder = (last?.sortOrder ?? 0) + 1;
  }
  const sectionId = uuidv7(ctx.clock);
  await rejectTakenName('section_name_idx', () =>
    tx.insert(section).values({
      orgId,
      id: sectionId,
      ensembleId: input.ensembleId,
      name: input.name,
      abbreviation: input.abbreviation ?? null,
      color: input.color,
      sortOrder,
      parentSectionId,
      retiredAt: null,
    }),
  );
  await tx.emit({
    type: 'section.defined',
    sectionId,
    ensembleId: input.ensembleId,
    name: input.name,
    parentSectionId,
  });
  return { sectionId };
}

export const createSectionCommand = defineCommand({
  type: 'section.create',
  scope: 'org',
  input: CreateSectionInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createSection,
});

/**
 * Throws `section_cycle` if `parentId` is the section or under it. Locks the ensemble first, as the
 * cycle trigger does, so the answer holds until the transaction ends.
 */
async function rejectCycle(
  tx: CommandTx,
  current: typeof section.$inferSelect,
  parentId: string,
): Promise<void> {
  const cycle = () => new CommandRejected('section_cycle', { status: 409 });
  if (parentId === current.id) throw cycle();
  await lockEnsemble(tx, current.orgId, current.ensembleId);
  const [hit] = await tx
    .select({ id: section.id })
    .from(section)
    .where(
      and(
        eq(section.orgId, current.orgId),
        eq(section.id, parentId),
        sql`${section.id} in ${sectionSubtree(current.id)}`,
      ),
    );
  if (hit) throw cycle();
}

/**
 * Changes a section's definition, only in the given fields that differ, and emits `section.changed`
 * with their column names. `retired: true` sets `retired_at` to the command's instant (if it isn't
 * set); `false` clears it. A new parent must be in the same ensemble (`ensemble_mismatch`) and not
 * the section or under it (`section_cycle`, checked before the trigger). If nothing differs it
 * writes and emits nothing. An ID the tenant can't see is `CommandNotFound`.
 */
export async function updateSection(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateSectionInput,
): Promise<{ changed: SectionField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findSection(tx, orgId, input.sectionId);
  const set: Partial<typeof section.$inferInsert> = {};
  const names = new Set<SectionField>();
  if (input.name !== undefined && input.name !== current.name) {
    set.name = input.name;
    names.add('name');
  }
  if (
    input.abbreviation !== undefined &&
    input.abbreviation !== current.abbreviation
  ) {
    set.abbreviation = input.abbreviation;
    names.add('abbreviation');
  }
  if (input.color !== undefined && input.color !== current.color) {
    set.color = input.color;
    names.add('color');
  }
  if (input.sortOrder !== undefined && input.sortOrder !== current.sortOrder) {
    set.sortOrder = input.sortOrder;
    names.add('sort_order');
  }
  const parentId = input.parentSectionId;
  if (parentId !== undefined && parentId !== current.parentSectionId) {
    if (parentId !== null) {
      if (parentId !== current.id) {
        const parent = await findSection(tx, orgId, parentId);
        if (parent.ensembleId !== current.ensembleId) throw ensembleMismatch();
      }
      await rejectCycle(tx, current, parentId);
    }
    set.parentSectionId = parentId;
    names.add('parent_section_id');
  }
  if (input.retired === true && current.retiredAt === null) {
    set.retiredAt = ctx.now;
    names.add('retired_at');
  } else if (input.retired === false && current.retiredAt !== null) {
    set.retiredAt = null;
    names.add('retired_at');
  }
  const changed = SECTION_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  await rejectTakenName('section_name_idx', () =>
    tx
      .update(section)
      .set(set)
      .where(and(eq(section.orgId, orgId), eq(section.id, current.id))),
  );
  await tx.emit({
    type: 'section.changed',
    sectionId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updateSectionCommand = defineCommand({
  type: 'section.update',
  scope: 'org',
  input: UpdateSectionInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateSection,
});
