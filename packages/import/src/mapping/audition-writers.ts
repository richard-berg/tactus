import {
  CommandNotFound,
  CommandRejected,
  createAudition,
  createAuditionStageDef,
  defineCustomField,
  setAuditionStage,
  updateAudition,
  updateAuditionStageDef,
  updateCustomField,
  updateOrgPerson,
} from '@tactus/commands';
import { schema } from '@tactus/db';
import {
  CreateAuditionInput,
  CreateAuditionStageDefInput,
  CustomFieldLabel,
  MAX_CUSTOM_TEXT_LENGTH,
  ProfileFields,
} from '@tactus/domain';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineWriter, type EntityWriter } from '../framework/index.ts';
import { resolve, updated } from './writers.ts';

const { audition, customFieldDef: field, orgPerson } = schema;
const referenceFields = {
  orgPersonId: true,
  ensembleId: true,
  seasonId: true,
  auditionStageDefId: true,
  sectionId: true,
} as const;
const auditionRefs = CreateAuditionInput.pick(referenceFields).strict();
const personRef = z.strictObject({ orgPersonId: z.uuid() });
const fieldDefinition = z.strictObject({
  key: z.enum(['website', 'heard_about']),
  label: CustomFieldLabel,
  entity: z.literal('org_person'),
  type: z.literal('text'),
  dataClass: z.literal('personal'),
  visibility: z.literal('admins'),
  memberEditable: z.literal(false),
});
const text = z.string().min(1).max(MAX_CUSTOM_TEXT_LENGTH).optional();
const profile = z.strictObject({
  bio: ProfileFields.shape.bio,
  custom: z.strictObject({ website: text, heard_about: text }),
});

function conflict(): never {
  throw new CommandRejected('commit_conflict', { status: 409 });
}

export const auditionWriters: readonly EntityWriter<unknown>[] = [
  defineWriter({
    op: 'audition_stage_def.upsert',
    entityType: 'audition_stage_def',
    input: CreateAuditionStageDefInput.strict(),
    async write(tx, ctx, { existingId, input }) {
      if (existingId)
        return updated(
          existingId,
          await updateAuditionStageDef(tx, ctx, {
            auditionStageDefId: existingId,
            ...input,
          }),
        );
      const result = await createAuditionStageDef(tx, ctx, input);
      return { id: result.auditionStageDefId, outcome: 'created' };
    },
  }),
  defineWriter({
    op: 'custom_field_def.upsert',
    entityType: 'custom_field_def',
    input: fieldDefinition,
    async write(tx, ctx, { existingId, input }) {
      if (existingId)
        return updated(
          existingId,
          await updateCustomField(tx, ctx, {
            fieldId: existingId,
            label: input.label,
          }),
        );
      const result = await defineCustomField(tx, ctx, input);
      return { id: result.fieldId, outcome: 'created' };
    },
  }),
  defineWriter({
    op: 'org_person.profile_import',
    entityType: 'org_person',
    natural: true,
    input: profile,
    async write(tx, ctx, { refs, input }) {
      const { orgPersonId } = resolve(personRef, refs);
      // Protect the read/check/update from an administrator's concurrent edit.
      const [current] = await tx
        .select({ bio: orgPerson.bio, custom: orgPerson.custom })
        .from(orgPerson)
        .where(
          and(
            eq(orgPerson.orgId, sql`tactus_org_id()`),
            eq(orgPerson.id, orgPersonId),
          ),
        )
        .for('update');
      if (!current) throw new CommandNotFound();
      const bio = !current.bio && input.bio;
      const custom = Object.fromEntries(
        Object.entries(input.custom).filter(
          ([key]) =>
            current.custom[key] === undefined || current.custom[key] === '',
        ),
      );
      const keys = Object.keys(custom);
      if (!bio && !keys.length)
        return { id: orgPersonId, outcome: 'unchanged' };
      if (keys.length) {
        // A definition can change between batches. Never put applicant data
        // into a member-visible or repurposed field, even on retry.
        const safe = await tx
          .select({ key: field.key })
          .from(field)
          .where(
            and(
              eq(field.orgId, sql`tactus_org_id()`),
              eq(field.entity, 'org_person'),
              inArray(field.key, keys),
              eq(field.type, 'text'),
              eq(field.dataClass, 'personal'),
              eq(field.visibility, 'admins'),
              eq(field.memberEditable, false),
              isNull(field.retiredAt),
            ),
          )
          .for('share');
        if (safe.length !== keys.length) conflict();
      }
      return updated(
        orgPersonId,
        await updateOrgPerson(tx, ctx, {
          orgPersonId,
          ...(bio && { patch: { bio } }),
          ...(keys.length && { custom }),
        }),
      );
    },
  }),
  defineWriter({
    op: 'audition.upsert',
    entityType: 'audition',
    input: CreateAuditionInput.omit(referenceFields).strict(),
    async write(tx, ctx, { existingId, input, refs }) {
      const ids = resolve(auditionRefs, refs);
      if (!existingId) {
        const result = await createAudition(tx, ctx, { ...ids, ...input });
        return { id: result.auditionId, outcome: 'created' };
      }
      // Product updates cannot move an audition to another applicant or season.
      const [current] = await tx
        .select({ id: audition.id })
        .from(audition)
        .where(
          and(
            eq(audition.orgId, sql`tactus_org_id()`),
            eq(audition.id, existingId),
            eq(audition.orgPersonId, ids.orgPersonId),
            eq(audition.ensembleId, ids.ensembleId),
            eq(audition.seasonId, ids.seasonId),
          ),
        );
      if (!current) conflict();
      const details = await updateAudition(tx, ctx, {
        auditionId: existingId,
        sectionId: ids.sectionId ?? null,
        scheduledAt: input.scheduledAt ?? null,
        inquiredAt: input.inquiredAt ?? null,
        auditionNotes: input.auditionNotes ?? null,
      });
      const stage = await setAuditionStage(tx, ctx, {
        auditionId: existingId,
        auditionStageDefId: ids.auditionStageDefId,
      });
      return {
        id: existingId,
        outcome:
          details.changed.length || stage.changed ? 'updated' : 'unchanged',
      };
    },
  }),
];
