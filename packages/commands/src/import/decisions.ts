import { schema, uuidv7 } from '@tactus/db';
import {
  RecordImportDecisionsInput,
  ResetImportDecisionsInput,
  StorableImportJson,
} from '@tactus/domain';
import { and, eq, inArray, or } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { administerOrg } from '../permissions/directory.ts';
import { imports } from './registry.ts';
import { reviewable, transition } from './runs.ts';

const { importReviewItem: item, importDecision: decision } = schema;

async function review(
  tx: CommandTx,
  ctx: HandlerContext,
  runId: string,
  ids: string[],
) {
  const run = await reviewable(tx, ctx, runId);
  const { orgId, profileId } = run;
  const target = and(
    eq(item.orgId, orgId),
    eq(item.runId, runId),
    inArray(item.id, ids),
  );
  const rows = await tx.select().from(item).where(target).for('update');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const subjects = ids.map((id) => {
    const row = byId.get(id);
    if (!row) throw new CommandNotFound();
    return {
      orgId,
      profileId,
      kind: row.kind,
      subjectKey: row.subjectKey,
      fingerprint: row.fingerprint,
      defaultValue: row.defaultValue,
      proposal: row.proposal,
    };
  });
  return { run, subjects, target };
}

/** Check cross-item rules under the run lock, after applying the whole batch.
 * Errors roll back the batch. A decision from an earlier preview only counts
 * if it was still valid on this run and has the same subject fingerprint. */
async function validateSets(
  tx: CommandTx,
  ctx: HandlerContext,
  { orgId, profileId, id }: typeof schema.importRun.$inferSelect,
  subjects: readonly { kind: string; subjectKey: string }[],
) {
  const sets = imports(ctx).valueSets;
  for (const kind of new Set(subjects.map((s) => s.kind))) {
    const values = sets?.get(kind);
    if (!values) continue;
    const rows = await tx
      .select({
        key: item.subjectKey,
        fallback: item.defaultValue,
        value: decision.value,
        saved: decision.id,
      })
      .from(item)
      .leftJoin(
        decision,
        and(
          eq(decision.orgId, orgId),
          eq(decision.profileId, profileId),
          eq(decision.kind, item.kind),
          eq(decision.subjectKey, item.subjectKey),
          eq(decision.fingerprint, item.fingerprint),
          eq(item.status, 'decided'),
        ),
      )
      .where(
        and(eq(item.orgId, orgId), eq(item.runId, id), eq(item.kind, kind)),
      );
    const parsed = values.safeParse(
      rows.map((row) => (row.saved ? row.value : row.fallback)),
    );
    if (!parsed.success) {
      const invalid = new Set(
        parsed.error.issues.map(({ path }) =>
          typeof path[0] === 'number' ? rows[path[0]]?.key : undefined,
        ),
      );
      const index = subjects.findLastIndex(
        (s) => s.kind === kind && invalid.has(s.subjectKey),
      );
      throw new CommandRejected('invalid_value', {
        status: 422,
        problemDetails: {
          index: index < 0 ? subjects.findIndex((s) => s.kind === kind) : index,
        },
      });
    }
  }
}

async function remap(
  tx: CommandTx,
  ctx: HandlerContext,
  run: typeof schema.importRun.$inferSelect,
  count: number,
) {
  await tx.emit({ type: 'import.decisions_recorded', runId: run.id, count });
  await transition(tx, ctx, run, 'mapping');
}

export const recordImportDecisionsCommand = defineCommand({
  type: 'import.record_decisions',
  scope: 'org',
  authorize: administerOrg,
  input: RecordImportDecisionsInput,
  async handler(tx, ctx, { runId, decisions }) {
    const { run, subjects, target } = await review(
      tx,
      ctx,
      runId,
      decisions.map((d) => d.reviewItemId),
    );
    const values = subjects.map((entry, index) => {
      const { defaultValue, proposal, ...subject } = entry;
      const registered = imports(ctx).decisions.get(subject.kind);
      const schema =
        typeof registered === 'function'
          ? registered(defaultValue, proposal)
          : registered;
      const parsed = schema?.safeParse(decisions[index]?.value);
      const value = StorableImportJson.safeParse(parsed?.data);
      // Drizzle binds a top-level null as SQL NULL in this NOT NULL column.
      if (!parsed?.success || !value.success || value.data === null)
        throw new CommandRejected('invalid_value', {
          status: 422,
          problemDetails: { index },
        });
      return { ...subject, id: uuidv7(ctx.clock), value: value.data };
    });
    for (const row of values) {
      await tx
        .insert(decision)
        .values(row)
        .onConflictDoUpdate({
          target: [
            decision.orgId,
            decision.profileId,
            decision.kind,
            decision.subjectKey,
          ],
          set: { value: row.value, fingerprint: row.fingerprint },
        });
    }
    await tx.update(item).set({ status: 'decided' }).where(target);
    await validateSets(tx, ctx, run, subjects);
    await remap(tx, ctx, run, decisions.length);
  },
});
export const resetImportDecisionsCommand = defineCommand({
  type: 'import.reset_decisions',
  scope: 'org',
  authorize: administerOrg,
  input: ResetImportDecisionsInput,
  async handler(tx, ctx, { runId, reviewItemIds }) {
    const { run, subjects } = await review(tx, ctx, runId, reviewItemIds);
    await tx
      .delete(decision)
      .where(
        and(
          eq(decision.orgId, run.orgId),
          eq(decision.profileId, run.profileId),
          or(
            ...subjects.map((s) =>
              and(
                eq(decision.kind, s.kind),
                eq(decision.subjectKey, s.subjectKey),
                eq(decision.fingerprint, s.fingerprint),
              ),
            ),
          ),
        ),
      );
    await validateSets(tx, ctx, run, subjects);
    await remap(tx, ctx, run, subjects.length);
  },
});
