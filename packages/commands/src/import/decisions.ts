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
    };
  });
  return { run, subjects, target };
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
    const values = subjects.map(({ defaultValue, ...subject }, index) => {
      const registered = imports(ctx).decisions.get(subject.kind);
      const schema =
        typeof registered === 'function'
          ? registered(defaultValue)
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
    await remap(tx, ctx, run, subjects.length);
  },
});
