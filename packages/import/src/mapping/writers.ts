import { Temporal } from '@tactus/clock';
import {
  CommandRejected,
  createEnsemble,
  createGroup,
  createOrgPerson,
  createPosition,
  createSeason,
  createSection,
  recordGroupMembershipHistory,
  recordPositionHolderHistory,
  recordSectionHistory,
  updateEnsemble,
  updateGroup,
  updateOrgPerson,
  updatePosition,
  updateSeason,
  updateSection,
} from '@tactus/commands';
import {
  CreateEnsembleInput,
  CreateSeasonInput,
  CreateSectionInput,
  GroupName,
  IsoInstant,
  PositionName,
  ProfileFields,
} from '@tactus/domain';
import { z } from 'zod';
import { defineWriter, type EntityWriter } from '../framework/index.ts';

type Written = Awaited<ReturnType<EntityWriter<unknown>['write']>>;

export function updated(
  id: string,
  { changed }: { changed: string[] },
): Written {
  return {
    id,
    outcome: changed.length ? 'updated' : 'unchanged',
  };
}

const validDuring = z
  .strictObject({
    from: IsoInstant,
    to: IsoInstant.nullable(),
  })
  .transform(({ from, to }) => ({
    from: Temporal.Instant.from(from),
    to: to === null ? null : Temporal.Instant.from(to),
  }))
  .refine(
    ({ from, to }) => to === null || Temporal.Instant.compare(from, to) < 0,
  );

export const history = z.strictObject({ validDuring });
const person = { orgPersonId: z.uuid() };
const ensemble = { ensembleId: z.uuid() };
const sectionRefs = z.strictObject({
  ...ensemble,
  parentSectionId: z.uuid().optional(),
});
const assignmentRefs = z.strictObject({
  ...person,
  ...ensemble,
  sectionId: z.uuid(),
});
const membershipRefs = z.strictObject({ ...person, groupId: z.uuid() });
const holderRefs = z.strictObject({ ...person, positionId: z.uuid() });

export function resolve<T>(
  schema: z.ZodType<T>,
  refs: Record<string, string>,
): T {
  const parsed = schema.safeParse(refs);
  if (!parsed.success)
    throw new CommandRejected('commit_conflict', { status: 409 });
  return parsed.data;
}

export function recorded(
  id: string,
  existingId: string | undefined,
  unchanged?: true,
): Written {
  return {
    id,
    outcome: unchanged ? 'unchanged' : existingId ? 'updated' : 'created',
  };
}

export const peopleWriters: readonly EntityWriter<unknown>[] = [
  defineWriter({
    op: 'org_person.upsert',
    entityType: 'org_person',
    input: ProfileFields.strict(),
    async write(tx, ctx, { input, existingId }) {
      if (existingId)
        return updated(
          existingId,
          await updateOrgPerson(tx, ctx, {
            orgPersonId: existingId,
            patch: input,
          }),
        );
      return {
        id: (await createOrgPerson(tx, ctx, input)).orgPersonId,
        outcome: 'created',
      };
    },
  }),
  defineWriter({
    op: 'ensemble.upsert',
    entityType: 'ensemble',
    input: CreateEnsembleInput.strict(),
    async write(tx, ctx, { input, existingId }) {
      if (existingId)
        return updated(
          existingId,
          await updateEnsemble(tx, ctx, { ensembleId: existingId, ...input }),
        );
      return {
        id: (await createEnsemble(tx, ctx, input)).ensembleId,
        outcome: 'created',
      };
    },
  }),
  defineWriter({
    op: 'season.upsert',
    entityType: 'season',
    input: CreateSeasonInput.strict(),
    async write(tx, ctx, { input, existingId }) {
      if (existingId)
        return updated(
          existingId,
          await updateSeason(tx, ctx, { seasonId: existingId, ...input }),
        );
      return {
        id: (await createSeason(tx, ctx, input)).seasonId,
        outcome: 'created',
      };
    },
  }),
  defineWriter({
    op: 'section.upsert',
    entityType: 'section',
    input: CreateSectionInput.omit({
      ensembleId: true,
      parentSectionId: true,
    }).strict(),
    async write(tx, ctx, { input, existingId, refs }) {
      const ids = resolve(sectionRefs, refs);
      if (existingId)
        return updated(
          existingId,
          await updateSection(tx, ctx, {
            sectionId: existingId,
            ...input,
            parentSectionId: ids.parentSectionId ?? null,
          }),
        );
      return {
        id: (await createSection(tx, ctx, { ...input, ...ids })).sectionId,
        outcome: 'created',
      };
    },
  }),
  defineWriter({
    op: 'group.upsert',
    entityType: 'person_group',
    input: z.strictObject({ name: GroupName }),
    async write(tx, ctx, { input, existingId }) {
      if (existingId)
        return updated(
          existingId,
          await updateGroup(tx, ctx, { groupId: existingId, ...input }),
        );
      return {
        id: (await createGroup(tx, ctx, { ...input, kind: 'manual' })).groupId,
        outcome: 'created',
      };
    },
  }),
  defineWriter({
    op: 'position.upsert',
    entityType: 'position',
    input: z.strictObject({ name: PositionName }),
    async write(tx, ctx, { input, existingId }) {
      if (existingId)
        return updated(
          existingId,
          await updatePosition(tx, ctx, { positionId: existingId, ...input }),
        );
      return {
        id: (await createPosition(tx, ctx, input)).positionId,
        outcome: 'created',
      };
    },
  }),
  defineWriter({
    op: 'section_assignment.record',
    entityType: 'section_assignment',
    input: history,
    async write(tx, ctx, { input, existingId, refs }) {
      const ids = resolve(assignmentRefs, refs);
      const result = await recordSectionHistory(tx, ctx, {
        ...input,
        existingId,
        ...ids,
      });
      return recorded(result.sectionAssignmentId, existingId, result.unchanged);
    },
  }),
  defineWriter({
    op: 'group_membership.record',
    entityType: 'group_membership',
    input: history,
    async write(tx, ctx, { input, existingId, refs }) {
      const ids = resolve(membershipRefs, refs);
      const result = await recordGroupMembershipHistory(tx, ctx, {
        ...input,
        existingId,
        ...ids,
      });
      return recorded(result.groupMembershipId, existingId, result.unchanged);
    },
  }),
  defineWriter({
    op: 'position_holder.record',
    entityType: 'position_holder',
    input: history,
    async write(tx, ctx, { input, existingId, refs }) {
      const ids = resolve(holderRefs, refs);
      const result = await recordPositionHolderHistory(tx, ctx, {
        ...input,
        existingId,
        ...ids,
      });
      return recorded(result.positionHolderId, existingId, result.unchanged);
    },
  }),
];
