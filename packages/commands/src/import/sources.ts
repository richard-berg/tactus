import { isDeepStrictEqual } from 'node:util';
import { Temporal } from '@tactus/clock';
import { schema, uuidv7 } from '@tactus/db';
import {
  ACTIVE_RUN_STATUSES,
  CONNECTION_STATUSES,
  CreateImportSourceInput,
  EnsureImportProfileInput,
  ImportJson,
  ImportSourceInput,
  SetImportSourceSecretInput,
  StorableImportJson,
  UpdateImportSourceInput,
  type ConnectorKind,
  type ImportSourceConfig,
} from '@tactus/domain';
import { parseSecretRef } from '@tactus/secrets';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { administerOrg } from '../permissions/directory.ts';
import { enabledConfig, imports } from './registry.ts';
import { refuseImportActor } from './shared.ts';

const {
  importProfile: profile,
  importSource: source,
  externalRef,
  importRun: run,
} = schema;

export async function idleProfile(tx: CommandTx, orgId: string) {
  // Serialize edits with the start of a run even when no run row exists yet.
  const [row] = await tx
    .select()
    .from(profile)
    .where(eq(profile.orgId, orgId))
    .for('update');
  await requireIdle(tx, orgId);
  return row;
}
async function requireIdle(tx: CommandTx, orgId: string) {
  const [active] = await tx
    .select({ id: run.id })
    .from(run)
    .where(and(eq(run.orgId, orgId), inArray(run.status, ACTIVE_RUN_STATUSES)))
    .limit(1);
  if (active) throw new CommandRejected('run_active');
}
const target = (orgId: string, id: string) =>
  and(eq(source.orgId, orgId), eq(source.id, id));
async function lockSource(
  tx: CommandTx,
  orgId: string,
  id: string,
  expectedSecretRef?: string | null,
) {
  const [row] = await tx
    .select()
    .from(source)
    .where(target(orgId, id))
    .for('update');
  if (!row) throw new CommandNotFound();
  // Pin the preflight reference for cleanup after a lost COMMIT reply.
  // A null expectation also protects a concurrent first credential save.
  if (expectedSecretRef !== undefined && expectedSecretRef !== row.secretRef)
    invalid();
  return row;
}
async function hasSourceRefs(tx: CommandTx, orgId: string, sourceId: string) {
  const [ref] = await tx
    .select({ id: externalRef.id })
    .from(externalRef)
    .where(
      and(eq(externalRef.orgId, orgId), eq(externalRef.sourceId, sourceId)),
    )
    .limit(1);
  return ref !== undefined;
}
function sameChoirGeniusSite(
  previous: ImportSourceConfig,
  next: ImportSourceConfig,
) {
  const from = previous.baseUrl;
  const to = next.baseUrl;
  if (from === to) return true;
  return (
    typeof from === 'string' &&
    typeof to === 'string' &&
    URL.canParse(from) &&
    URL.canParse(to) &&
    new URL(from).origin === new URL(to).origin
  );
}
function invalid(): never {
  throw new CommandRejected('invalid_config', { status: 422 });
}
function configFor(
  ctx: HandlerContext,
  connector: ConnectorKind,
  value: ImportJson,
) {
  const schema = enabledConfig(ctx, tenantOf(ctx), connector);
  const result = schema.safeParse(value);
  if (!result.success) invalid();
  const config = z.record(z.string(), ImportJson).safeParse(result.data);
  if (
    !config.success ||
    // Connector transforms and defaults can introduce new text.
    !StorableImportJson.safeParse(config.data).success ||
    (typeof value === 'object' &&
      value !== null &&
      Object.keys(value).some((k) => !Object.hasOwn(config.data, k)))
  )
    invalid();
  return config.data;
}

export const ensureImportProfileCommand = defineCommand({
  type: 'import.ensure_profile',
  scope: 'org',
  input: EnsureImportProfileInput,
  authorize: administerOrg,
  async handler(tx, ctx, { preset }) {
    const orgId = tenantOf(ctx);
    const [current] = await tx
      .select({ profileId: profile.id, preset: profile.preset })
      .from(profile)
      .where(eq(profile.orgId, orgId));
    if (current?.preset === preset) return { profileId: current.profileId };
    const [saved] = await tx
      .insert(profile)
      .values({ orgId, id: uuidv7(ctx.clock), preset })
      .onConflictDoUpdate({ target: profile.orgId, set: { preset } })
      .returning({ profileId: profile.id });
    if (!saved) throw new CommandNotFound();
    // The upsert holds the same profile lock as start_run, including when
    // another admin created the profile after our initial no-op check.
    await requireIdle(tx, orgId);
    await tx.emit({ type: 'import.profile_saved', ...saved, preset });
    return saved;
  },
});
export const createImportSourceCommand = defineCommand({
  type: 'import.create_source',
  scope: 'org',
  input: CreateImportSourceInput,
  authorize: administerOrg,
  async handler(tx, ctx, { connector, label, config }) {
    const orgId = tenantOf(ctx);
    const row = await idleProfile(tx, orgId);
    if (!row) throw new CommandRejected('profile_missing');
    const sourceId = uuidv7(ctx.clock);
    const inserted = await tx
      .insert(source)
      .values({
        id: sourceId,
        orgId,
        profileId: row.id,
        connector,
        label,
        config: configFor(ctx, connector, config),
        connectionStatus: 'untested',
      })
      .onConflictDoNothing({ target: [source.orgId, source.connector] })
      .returning({ id: source.id });
    if (!inserted.length) throw new CommandRejected('source_exists');
    await tx.emit({ type: 'import.source_created', connector, sourceId });
    return { sourceId };
  },
});
export const updateImportSourceCommand = defineCommand({
  type: 'import.update_source',
  scope: 'org',
  input: UpdateImportSourceInput,
  authorize: administerOrg,
  async handler(tx, ctx, { sourceId, label, config }) {
    const orgId = tenantOf(ctx);
    const [existing] = await tx
      .select()
      .from(source)
      .where(target(orgId, sourceId));
    if (!existing) throw new CommandNotFound();
    if (
      (label === undefined || existing.label === label) &&
      (config === undefined ||
        isDeepStrictEqual(
          existing.config,
          configFor(ctx, existing.connector, config),
        ))
    )
      return requireIdle(tx, orgId);
    await idleProfile(tx, orgId);
    const row = await lockSource(tx, orgId, sourceId);
    const next =
      config === undefined ? row.config : configFor(ctx, row.connector, config);
    const changed = !isDeepStrictEqual(row.config, next);
    // Check the locked row so a concurrent secret update cannot rebind credentials.
    if (
      changed &&
      row.connector === 'choirgenius' &&
      !sameChoirGeniusSite(row.config, next) &&
      (row.secretRef !== null || (await hasSourceRefs(tx, orgId, sourceId)))
    )
      invalid();
    await tx
      .update(source)
      .set({
        label: label ?? row.label,
        ...(changed
          ? {
              config: next,
              connectionStatus: 'untested' as const,
              connectionCheckedAt: null,
            }
          : {}),
      })
      .where(target(orgId, sourceId));
    await tx.emit({ type: 'import.source_updated', sourceId });
  },
});

async function enqueueCheck(
  tx: CommandTx,
  ctx: HandlerContext,
  sourceId: string,
) {
  await tx.enqueue(
    imports(ctx).tasks.check,
    { sourceId },
    { maxAttempts: 1, queueName: 'import.check.' + sourceId },
  );
}

export function sourceSecretMatches(sourceId: string, ref: string): boolean {
  try {
    return parseSecretRef(ref).id.startsWith('tactus-import-' + sourceId + '-');
  } catch {
    return false;
  }
}

export const setImportSourceSecretCommand = defineCommand({
  type: 'import.set_source_secret',
  scope: 'org',
  input: SetImportSourceSecretInput,
  authorize: administerOrg,
  async handler(tx, ctx, { sourceId, secretRef, expected }) {
    const orgId = tenantOf(ctx);
    const row = await lockSource(tx, orgId, sourceId, expected?.secretRef);
    // An unbound source can move while the API is writing its first secret.
    if (
      !sourceSecretMatches(sourceId, secretRef) ||
      secretRef === row.secretRef ||
      (expected &&
        (expected.connector !== row.connector ||
          (row.connector === 'choirgenius' &&
            !sameChoirGeniusSite(expected.config, row.config))))
    )
      invalid();
    await tx
      .update(source)
      .set({
        secretRef,
        connectionStatus: 'untested',
        connectionCheckedAt: null,
      })
      .where(target(orgId, sourceId));
    await tx.emit({ type: 'import.source_credentials_set', sourceId });
    await enqueueCheck(tx, ctx, sourceId);
    return { previousSecretRef: row.secretRef };
  },
});
export const checkImportSourceCommand = defineCommand({
  type: 'import.check_source',
  scope: 'org',
  input: ImportSourceInput,
  authorize: administerOrg,
  async handler(tx, ctx, { sourceId }) {
    const row = await lockSource(tx, tenantOf(ctx), sourceId);
    if (!row.secretRef) throw new CommandRejected('credentials_missing');
    await tx.emit({ type: 'import.source_check_requested', sourceId });
    await enqueueCheck(tx, ctx, sourceId);
  },
});
export const deleteImportSourceCommand = defineCommand({
  type: 'import.delete_source',
  scope: 'org',
  input: ImportSourceInput.extend({
    expectedSecretRef: z.string().nullable().optional(),
  }),
  authorize: administerOrg,
  async handler(tx, ctx, { sourceId, expectedSecretRef }) {
    const orgId = tenantOf(ctx);
    const [existing] = await tx
      .select()
      .from(source)
      .where(target(orgId, sourceId));
    if (!existing) throw new CommandNotFound();
    await idleProfile(tx, orgId);
    const row = await lockSource(tx, orgId, sourceId, expectedSecretRef);
    if (await hasSourceRefs(tx, orgId, sourceId))
      throw new CommandRejected('source_has_refs');
    await tx.delete(source).where(target(orgId, sourceId));
    await tx.emit({ type: 'import.source_deleted', sourceId });
    return { previousSecretRef: row.secretRef };
  },
});
export const recordImportSourceCheckCommand = defineCommand({
  type: 'import.record_source_check',
  scope: 'org',
  authorize: refuseImportActor,
  system: ['job.import.check_source'],
  input: ImportSourceInput.extend({
    status: z.enum(CONNECTION_STATUSES).exclude(['untested']),
    retrySince: z.iso.datetime().optional(),
    expected: z
      .strictObject({ config: ImportJson, secretRef: z.string().nullable() })
      .optional(),
  }),
  async handler(tx, ctx, { sourceId, status, expected, retrySince }) {
    const orgId = tenantOf(ctx);
    const row = await lockSource(tx, orgId, sourceId);
    if (
      expected &&
      (row.secretRef !== expected.secretRef ||
        !isDeepStrictEqual(expected.config, row.config))
    )
      throw new CommandNotFound();
    if (
      retrySince &&
      row.connectionStatus === status &&
      row.connectionCheckedAt &&
      Temporal.Instant.compare(row.connectionCheckedAt, retrySince) >= 0
    )
      throw new CommandNotFound();
    await tx
      .update(source)
      .set({ connectionStatus: status, connectionCheckedAt: ctx.now })
      .where(target(orgId, sourceId));
    await tx.emit({ type: 'import.source_checked', sourceId, status });
  },
});
