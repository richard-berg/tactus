import { AudienceError, lockAudiences } from '@tactus/audience';
import { timeContext, type TimeContext } from '@tactus/clock';
import { getOrg, schema, uuidv7, type DbExecutor } from '@tactus/db';
import {
  PIPELINE_EMPHASES,
  PIPELINE_PRESETS,
  PIPELINE_PRESET_KEYS,
} from '@tactus/domain';
import {
  buildPipelineView,
  formatMessage,
  UnknownPipelineEnsemble,
} from '@tactus/notify';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { administerOrg } from '../permissions/directory.ts';
import { createGroup } from '../taxonomy/groups.ts';

const { pipelineSection: section, personGroup } = schema;
const limit = 20;

export const InstallPipelinePresetsInput = z.strictObject({
  keys: z.array(z.enum(PIPELINE_PRESET_KEYS)).optional(),
});
export type InstallPipelinePresetsInput = z.infer<
  typeof InstallPipelinePresetsInput
>;
export const SetPipelineSectionsInput = z.strictObject({
  sections: z
    .array(
      z.strictObject({
        groupId: z.uuid(),
        emphasis: z.enum(PIPELINE_EMPHASES),
      }),
    )
    .max(limit),
});
export type SetPipelineSectionsInput = z.infer<typeof SetPipelineSectionsInput>;

// Both writes build their response before commit. Even unchanged sections can
// stop resolving when the org's catalog changes, e.g. a retired select option.
export async function readPipelineView(
  tx: DbExecutor,
  ctx: TimeContext & { orgId: string },
  {
    ensembleId,
    replacing,
  }: { ensembleId?: string | undefined; replacing?: boolean } = {},
) {
  try {
    return await buildPipelineView(tx, ctx, { ensembleId });
  } catch (error) {
    if (error instanceof UnknownPipelineEnsemble) throw new CommandNotFound();
    if (error instanceof AudienceError)
      throw new CommandRejected('invalid_audience', {
        status: replacing ? 422 : 409,
      });
    throw error;
  }
}

async function lockedSections(tx: CommandTx, orgId: string) {
  // Both commands serialize even on an empty pipeline. Group creation takes the same lock.
  await lockAudiences(tx, orgId);
  return tx
    .select()
    .from(section)
    .where(eq(section.orgId, orgId))
    .orderBy(section.sortOrder);
}

export async function installPipelinePresets(
  tx: CommandTx,
  ctx: HandlerContext,
  input: InstallPipelinePresetsInput,
) {
  const orgId = tenantOf(ctx);
  const current = await lockedSections(tx, orgId);
  const missing = PIPELINE_PRESETS.filter(
    ({ key }) =>
      (!input.keys || input.keys.includes(key)) &&
      !current.some((row) => row.presetKey === key),
  );
  if (current.length + missing.length > limit)
    throw new CommandRejected('too_many_sections');
  const keys = missing.map((p) => p.key);
  const groupIds: string[] = [];
  const result = async () => ({
    keys,
    groupIds,
    view: await readPipelineView(tx, {
      ...timeContext(ctx.clock, null),
      orgId,
    }),
  });
  if (!missing.length) return result();
  const { locale } = await getOrg(tx);
  let order = current.at(-1)?.sortOrder ?? -1;
  for (const { key, expression, emphasis, nameKey } of missing) {
    const name = formatMessage(nameKey, locale, {});
    let groupId: string;
    try {
      ({ groupId } = await createGroup(tx, ctx, {
        kind: 'expression',
        name,
        expression: { ...expression },
      }));
    } catch (error) {
      if (error instanceof CommandRejected && error.code === 'name_taken')
        throw new CommandRejected('name_taken', { problemDetails: { key } });
      throw error;
    }
    groupIds.push(groupId);
    await tx.insert(section).values({
      orgId,
      id: uuidv7(ctx.clock),
      sortOrder: ++order,
      groupId,
      presetKey: key,
      emphasis,
    });
  }
  await tx.emit({ type: 'pipeline.presets_installed', keys, groupIds });
  return result();
}

export async function setPipelineSections(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetPipelineSectionsInput,
) {
  const orgId = tenantOf(ctx);
  const current = await lockedSections(tx, orgId);
  const sections = input.sections.map(({ groupId, emphasis }) => ({
    groupId: groupId.toLowerCase(),
    emphasis,
  }));
  const groupIds = sections.map((s) => s.groupId);
  if (new Set(groupIds).size !== groupIds.length)
    throw new CommandRejected('duplicate_group', { status: 422 });
  const result = async (changed: boolean) => ({
    changed,
    view: await readPipelineView(
      tx,
      { ...timeContext(ctx.clock, null), orgId },
      { replacing: true },
    ),
  });
  if (
    current.length === sections.length &&
    sections.every(
      ({ groupId, emphasis }, i) =>
        current[i]?.groupId === groupId && current[i].emphasis === emphasis,
    )
  )
    return result(false);
  const groups = await tx
    .select({ id: personGroup.id })
    .from(personGroup)
    .where(
      and(eq(personGroup.orgId, orgId), inArray(personGroup.id, groupIds)),
    );
  if (groups.length !== groupIds.length) throw new CommandNotFound();
  const retained = new Map(current.map((s) => [s.groupId, s]));
  await tx.delete(section).where(eq(section.orgId, orgId));
  if (sections.length)
    await tx.insert(section).values(
      sections.map(({ groupId, emphasis }, sortOrder) => {
        const old = retained.get(groupId);
        return {
          orgId,
          id: old?.id ?? uuidv7(ctx.clock),
          groupId,
          emphasis,
          sortOrder,
          presetKey: old?.presetKey ?? null,
        };
      }),
    );
  await tx.emit({ type: 'pipeline.sections_changed', groupIds });
  return result(true);
}

export const installPipelinePresetsCommand = defineCommand({
  type: 'pipeline.install_presets',
  scope: 'org',
  input: InstallPipelinePresetsInput,
  authorize: administerOrg,
  handler: installPipelinePresets,
});
export const setPipelineSectionsCommand = defineCommand({
  type: 'pipeline.set_sections',
  scope: 'org',
  input: SetPipelineSectionsInput,
  authorize: administerOrg,
  handler: setPipelineSections,
});
