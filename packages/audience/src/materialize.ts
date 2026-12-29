// Materialized membership of expression groups and the group DAG check (#40, domain model §5).
// The write functions take a command's transaction, so this package doesn't depend on
// @tactus/commands. Every function that reads the group graph or writes membership first takes the
// org's advisory lock, so saves and refreshes in one org run one at a time.
import type { Clock, Temporal } from '@tactus/clock';
import { activeAt, schema, uuidv7, type DbExecutor } from '@tactus/db';
import {
  parseAudienceExpression,
  type AudienceExpression,
  type AudienceRefreshStatus,
  type DomainEvent,
} from '@tactus/domain';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import type { ClientBase } from 'pg';
import {
  assertTenant,
  database,
  evaluateAudience,
  type AudienceExecutor,
} from './evaluate.ts';
import { AudienceError, type AudienceErrorCode } from './types.ts';
import { kindNodes } from './walk.ts';

const { audienceMember, audienceRefresh, groupMembership, personGroup } =
  schema;

/** A command's transaction. */
export type AudienceTx = DbExecutor & {
  emit(
    event: Extract<DomainEvent, { type: 'audience.membership_changed' }>,
  ): Promise<void>;
};

/** What a command's handler context provides. */
export interface AudienceWriteContext {
  readonly orgId: string | null;
  readonly now: Temporal.Instant;
  readonly clock: Clock;
}

/** Saving the change would make expression groups reference each other in a cycle (invariant 8). */
export class GroupCycleError extends AudienceError {
  /** Group IDs: each references the next, and the last references the first. */
  readonly cycle: readonly string[];
  constructor(cycle: readonly string[]) {
    super('groupCycle');
    this.cycle = cycle;
  }
}

/** Rows per insert, far below Postgres's limit on bound values. */
const INSERT_BATCH = 1000;

function orgOf(ctx: AudienceWriteContext): string {
  if (ctx.orgId === null) throw new AudienceError('tenantMismatch');
  return ctx.orgId;
}

/** Takes the org's audience lock until the transaction ends. */
export async function lockAudiences(
  tx: { execute(query: SQL): PromiseLike<unknown> },
  orgId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`tactus.audience:${orgId.toLowerCase()}`}::text, 0))`,
  );
}

/** The groups a stored expression references, anywhere in it. It needn't parse. */
function references(expression: unknown) {
  if (!expression || typeof expression !== 'object') return [];
  const refs: { id: string; during: boolean }[] = [];
  for (const node of kindNodes(expression)) {
    if (node['kind'] === 'inGroup' && typeof node['group'] === 'string') {
      const at = node['at'];
      refs.push({
        id: node['group'],
        during:
          typeof at === 'object' &&
          at !== null &&
          'kind' in at &&
          at.kind === 'during',
      });
    }
  }
  return refs;
}

/**
 * Throws `GroupCycleError` if giving `groupId` this expression (`null`: making it manual) would let
 * expression groups reach a cycle from it. References to manual groups are leaves.
 * Also reports groups that require this group to stay manual, from the same locked graph.
 */
export async function assertAcyclicGroups(
  tx: AudienceTx,
  ctx: AudienceWriteContext,
  change: { groupId: string; expression: AudienceExpression | null },
): Promise<{ duringDependents: string[] }> {
  const orgId = orgOf(ctx);
  await lockAudiences(tx, orgId);
  // References and stored IDs are lower case; a caller's ID needn't be.
  const groupId = change.groupId.toLowerCase();
  const rows = await tx
    .select({ id: personGroup.id, expression: personGroup.expression })
    .from(personGroup)
    .where(
      and(eq(personGroup.orgId, orgId), eq(personGroup.kind, 'expression')),
    );
  const graph = new Map(
    rows.map((row) => [row.id, references(row.expression)]),
  );
  if (change.expression === null) graph.delete(groupId);
  else graph.set(groupId, references(change.expression));

  const path: string[] = [];
  const done = new Set<string>();
  const visit = (id: string): void => {
    const start = path.indexOf(id);
    if (start >= 0) throw new GroupCycleError(path.slice(start));
    const next = graph.get(id);
    if (next === undefined || done.has(id)) return;
    path.push(id);
    for (const ref of next) visit(ref.id);
    path.pop();
    done.add(id);
  };
  visit(groupId);

  const duringDependents: string[] = [];
  for (const [id, refs] of graph) {
    if (refs.some((ref) => ref.id === groupId && ref.during)) {
      duringDependents.push(id);
    }
  }
  return { duringDependents: duringDependents.sort() };
}

export interface GroupRefresh {
  added: number;
  removed: number;
  status: AudienceRefreshStatus;
}

/**
 * Makes `audience_member` match the expression group's members at `ctx.now`, writing only the
 * difference, and emits `audience.membership_changed` if there is one. An `AudienceError` keeps the
 * current members and records `failed` with its code; other errors propagate.
 */
export async function refreshGroup(
  tx: AudienceTx,
  ctx: AudienceWriteContext,
  id: string,
): Promise<GroupRefresh> {
  const orgId = orgOf(ctx);
  await lockAudiences(tx, orgId);
  const [group] = await tx
    .select({
      id: personGroup.id,
      kind: personGroup.kind,
      expression: personGroup.expression,
    })
    .from(personGroup)
    .where(and(eq(personGroup.orgId, orgId), eq(personGroup.id, id)));
  if (group?.kind !== 'expression') {
    throw new AudienceError('unknownReference');
  }
  const groupId = group.id;
  const ofGroup = and(
    eq(audienceMember.orgId, orgId),
    eq(audienceMember.groupId, groupId),
  );
  const current = (
    await tx
      .select({ orgPersonId: audienceMember.orgPersonId })
      .from(audienceMember)
      .where(ofGroup)
  ).map((row) => row.orgPersonId);
  const [state] = await tx
    .select()
    .from(audienceRefresh)
    .where(
      and(
        eq(audienceRefresh.orgId, orgId),
        eq(audienceRefresh.groupId, groupId),
      ),
    );

  /** Writes the status row, only if it would say something new (or membership changed). */
  const record = async (
    errorCode: AudienceErrorCode | null,
    memberCount: number,
    changed: boolean,
  ) => {
    const status: AudienceRefreshStatus = errorCode === null ? 'ok' : 'failed';
    const values = {
      status,
      errorCode,
      memberCount,
      membersAsOf: ctx.now,
    };
    if (!state) {
      await tx
        .insert(audienceRefresh)
        .values({ orgId, id: uuidv7(ctx.clock), groupId, ...values });
    } else if (
      changed ||
      state.status !== status ||
      state.errorCode !== errorCode ||
      // A deleted person's rows cascade away without a refresh.
      state.memberCount !== memberCount
    ) {
      await tx
        .update(audienceRefresh)
        .set(values)
        .where(
          and(
            eq(audienceRefresh.orgId, orgId),
            eq(audienceRefresh.id, state.id),
          ),
        );
    }
  };

  await tx.execute(sql`savepoint audience_refresh`);
  let members: string[];
  try {
    const parsed = parseAudienceExpression(group.expression);
    if (!parsed.ok) {
      throw new AudienceError(parsed.issues[0]?.code ?? 'invalidShape');
    }
    members = await evaluateAudience(tx, parsed.value, {
      orgId,
      now: ctx.now,
    });
    await tx.execute(sql`release savepoint audience_refresh`);
  } catch (error) {
    if (!(error instanceof AudienceError)) throw error;
    await tx.execute(sql`rollback to savepoint audience_refresh`);
    await tx.execute(sql`release savepoint audience_refresh`);
    await record(error.code, current.length, false);
    return { added: 0, removed: 0, status: 'failed' };
  }

  const before = new Set(current);
  const after = new Set(members);
  const added = members.filter((id) => !before.has(id)).sort();
  const removed = current.filter((id) => !after.has(id)).sort();
  for (let i = 0; i < added.length; i += INSERT_BATCH) {
    await tx.insert(audienceMember).values(
      added.slice(i, i + INSERT_BATCH).map((orgPersonId) => ({
        orgId,
        id: uuidv7(ctx.clock),
        groupId,
        orgPersonId,
      })),
    );
  }
  if (removed.length > 0) {
    await tx
      .delete(audienceMember)
      .where(
        and(
          ofGroup,
          sql`${audienceMember.orgPersonId} = any(${sql.param(removed)}::uuid[])`,
        ),
      );
  }
  const changed = added.length > 0 || removed.length > 0;
  await record(null, members.length, changed);
  if (changed) {
    await tx.emit({
      type: 'audience.membership_changed',
      groupId,
      added,
      removed,
    });
  }
  return { added: added.length, removed: removed.length, status: 'ok' };
}

/** Refreshes every expression group in the org, in ID order. */
export async function refreshOrgAudiences(
  tx: AudienceTx,
  ctx: AudienceWriteContext,
): Promise<void> {
  const orgId = orgOf(ctx);
  await lockAudiences(tx, orgId);
  const groups = await tx
    .select({ id: personGroup.id })
    .from(personGroup)
    .where(
      and(eq(personGroup.orgId, orgId), eq(personGroup.kind, 'expression')),
    )
    .orderBy(asc(personGroup.id));
  for (const { id } of groups) await refreshGroup(tx, ctx, id);
}

/**
 * The group's members, sorted OrgPerson IDs. `live: false` reads an expression group's
 * `audience_member` rows and a manual group's memberships at `now`; it's only for the real current
 * instant. Any other instant (time travel, a past or future date) must pass `live: true`, which
 * evaluates the group at `now`. Never for access decisions: use `isInExpressionGroup()`.
 */
export async function groupMembers(
  client: ClientBase | AudienceExecutor,
  args: {
    orgId: string;
    groupId: string;
    now: Temporal.Instant;
    live: boolean;
    defaultEnsembleId?: string;
  },
): Promise<string[]> {
  const { orgId, now } = args;
  // An expression's references must be lower case.
  const groupId = args.groupId.toLowerCase();
  await assertTenant(client, orgId);
  const db = 'select' in client ? client : database(client);
  if (args.live) {
    await lockAudiences('select' in client ? client : database(client), orgId);
    return evaluateAudience(
      client,
      { version: 1, root: { kind: 'inGroup', group: groupId } },
      {
        orgId,
        now,
        ...(args.defaultEnsembleId
          ? { defaultEnsembleId: args.defaultEnsembleId }
          : {}),
      },
    );
  }
  const [group] = await db
    .select({ kind: personGroup.kind })
    .from(personGroup)
    .where(and(eq(personGroup.orgId, orgId), eq(personGroup.id, groupId)));
  if (!group) throw new AudienceError('unknownReference');
  const rows =
    group.kind === 'expression'
      ? await db
          .select({ orgPersonId: audienceMember.orgPersonId })
          .from(audienceMember)
          .where(
            and(
              eq(audienceMember.orgId, orgId),
              eq(audienceMember.groupId, groupId),
            ),
          )
          .orderBy(asc(audienceMember.orgPersonId))
      : await db
          .select({ orgPersonId: groupMembership.orgPersonId })
          .from(groupMembership)
          .where(
            and(
              eq(groupMembership.orgId, orgId),
              eq(groupMembership.groupId, groupId),
              activeAt(groupMembership.validDuring, now),
            ),
          )
          .orderBy(asc(groupMembership.orgPersonId));
  return rows.map((row) => row.orgPersonId);
}
