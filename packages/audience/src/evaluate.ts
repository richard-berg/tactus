import type { Temporal } from '@tactus/clock';
import {
  DATA_CLASSES,
  decodePlainDate,
  schema,
  SESSION_SETTINGS,
} from '@tactus/db';
import {
  AUDIENCE_LIMITS,
  CUSTOM_FIELD_TYPES,
  parseAudienceExpression,
  type AudienceExpression,
} from '@tactus/domain';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { ClientBase } from 'pg';
import { compileAudience } from './compile.ts';
import { resolveAudience } from './resolve.ts';
import { AudienceError, type AudienceCatalog } from './types.ts';
import { kindNodes } from './walk.ts';

export interface EvaluationContext {
  orgId: string;
  now: Temporal.Instant;
  subject?: { productionId: string };
}

// pg-proxy supports ClientBase without pretending it is a PoolClient. Only SELECT builders use it;
// date projections are text so pg never constructs Date values before the Temporal codecs run.
function database(client: ClientBase) {
  return drizzle(async (text: string, params: unknown[]) => {
    const result = await client.query<unknown[]>({
      text,
      values: params,
      rowMode: 'array',
    });
    return { rows: result.rows };
  });
}

async function assertTenant(client: ClientBase, orgId: string): Promise<void> {
  const query = new PgDialect().sqlToQuery(
    sql`select current_setting(${SESSION_SETTINGS.orgId}::text, true) as org_id`,
  );
  const result = await client.query<{ org_id: string | null }>(
    query.sql,
    query.params,
  );
  if (result.rows[0]?.org_id !== orgId)
    throw new AudienceError('tenantMismatch');
}

function parse(input: unknown): AudienceExpression {
  const parsed = parseAudienceExpression(input);
  if (!parsed.ok) {
    const issue = parsed.issues[0];
    throw new AudienceError(issue?.code ?? 'invalidShape', issue?.path ?? []);
  }
  return parsed.value;
}

export async function loadAudienceCatalog(
  client: ClientBase,
  args: { orgId: string; expr: AudienceExpression },
): Promise<AudienceCatalog> {
  await assertTenant(client, args.orgId);
  const expression = parse(args.expr);
  const db = database(client);
  const tenant = sql`${args.orgId}::uuid`;
  const [org] = await db
    .select({ timeZone: schema.org.timeZone })
    .from(schema.org)
    .where(eq(schema.org.id, args.orgId));
  if (!org) throw new AudienceError('unknownReference');
  const ensembles = await db
    .select({ id: schema.ensemble.id, isDefault: schema.ensemble.isDefault })
    .from(schema.ensemble)
    .where(sql`${schema.ensemble.orgId} = ${tenant}`);
  const sections = await db
    .select({
      id: schema.section.id,
      ensembleId: schema.section.ensembleId,
      parentId: schema.section.parentSectionId,
    })
    .from(schema.section)
    .where(sql`${schema.section.orgId} = ${tenant}`);
  const positions = await db
    .select({ id: schema.position.id })
    .from(schema.position)
    .where(sql`${schema.position.orgId} = ${tenant}`);
  const seasons = await db
    .select({
      id: schema.season.id,
      startsOn: sql<string>`${schema.season.startsOn}::text`,
      endsOn: sql<string>`${schema.season.endsOn}::text`,
    })
    .from(schema.season)
    .where(sql`${schema.season.orgId} = ${tenant}`);

  const seen = new Set<string>();
  const fields = new Set<string>();
  const groups: AudienceCatalog['groups'][number][] = [];
  let pending = [expression];
  let total = 0;
  while (pending.length) {
    const ids = new Set<string>();
    for (const expression of pending) {
      for (const node of kindNodes(expression)) {
        if (++total > AUDIENCE_LIMITS.maxExpandedNodes)
          throw new AudienceError('tooLarge');
        if (
          node.kind === 'inGroup' &&
          typeof node.group === 'string' &&
          !seen.has(node.group)
        )
          ids.add(node.group);
        if (node.kind === 'customField' && typeof node.field === 'string')
          fields.add(node.field);
      }
    }
    if (!ids.size) break;
    ids.forEach((id) => {
      seen.add(id);
    });
    const rows = await db
      .select({
        id: schema.personGroup.id,
        kind: schema.personGroup.kind,
        expression: schema.personGroup.expression,
      })
      .from(schema.personGroup)
      .where(
        sql`${schema.personGroup.orgId} = ${tenant} and ${schema.personGroup.id} = any(${sql.param([...ids])}::uuid[])`,
      );
    pending = [];
    for (const row of rows) {
      if (row.kind !== 'manual' && row.kind !== 'expression')
        throw new AudienceError('invalidShape');
      const expression =
        row.kind === 'expression' ? parse(row.expression) : null;
      groups.push({ id: row.id, kind: row.kind, expression });
      if (expression) pending.push(expression);
    }
  }
  const customFields: AudienceCatalog['customFields'][number][] = [];
  if (fields.size) {
    const rows = await db
      .select({
        id: schema.customFieldDef.id,
        entity: schema.customFieldDef.entity,
        key: schema.customFieldDef.key,
        type: schema.customFieldDef.type,
        dataClass: schema.customFieldDef.dataClass,
        options: schema.customFieldDef.options,
        retired: sql<boolean>`${schema.customFieldDef.retiredAt} is not null`,
      })
      .from(schema.customFieldDef)
      .where(
        sql`${schema.customFieldDef.orgId} = ${tenant} and ${schema.customFieldDef.id} = any(${sql.param([...fields])}::uuid[])`,
      );
    for (const row of rows) {
      const type = CUSTOM_FIELD_TYPES.find((type) => type === row.type);
      const dataClass = DATA_CLASSES.find(
        (dataClass) => dataClass === row.dataClass,
      );
      if (!type || !dataClass) throw new AudienceError('invalidShape');
      customFields.push({
        ...row,
        type,
        dataClass,
        options:
          row.options?.map((option) => ({
            value: option.value,
            retired: option.retired ?? false,
          })) ?? null,
      });
    }
  }
  return {
    orgId: args.orgId,
    timeZone: org.timeZone,
    defaultEnsembleId:
      ensembles.find((ensemble) => ensemble.isDefault)?.id ?? null,
    ensembles,
    sections,
    positions,
    groups,
    customFields,
    seasons: seasons.map((season) => ({
      id: season.id,
      startsOn: decodePlainDate(season.startsOn),
      endsOn: decodePlainDate(season.endsOn),
    })),
    productions: [],
    events: [],
    rosterStateDefs: [],
    attendanceValueDefs: [],
  };
}

async function evaluate(
  client: ClientBase,
  expr: AudienceExpression,
  ctx: EvaluationContext,
  orgPersonId?: string,
): Promise<string[]> {
  const catalog = await loadAudienceCatalog(client, { orgId: ctx.orgId, expr });
  const resolved = resolveAudience(expr, {
    catalog,
    now: ctx.now,
    ...(ctx.subject ? { subject: ctx.subject } : {}),
  });
  // The singleton restriction is compiler-owned, not user input, so it doesn't consume AST limits.
  const root =
    orgPersonId === undefined
      ? resolved
      : {
          version: 1 as const,
          root: {
            kind: 'and' as const,
            of: [
              { kind: 'people' as const, ids: [orgPersonId] },
              resolved.root,
            ],
          },
        };
  const query = compileAudience(root, ctx);
  const result = await client.query<{ org_person_id: string }>(
    query.text,
    query.params,
  );
  return result.rows.map((row) => row.org_person_id);
}

export function evaluateAudience(
  client: ClientBase,
  expr: AudienceExpression,
  ctx: EvaluationContext,
): Promise<string[]> {
  return evaluate(client, expr, ctx);
}

export async function isAudienceMember(
  client: ClientBase,
  expr: AudienceExpression,
  ctx: EvaluationContext & { orgPersonId: string },
): Promise<boolean> {
  return (await evaluate(client, expr, ctx, ctx.orgPersonId)).length > 0;
}

export async function isInExpressionGroup(
  client: ClientBase,
  args: {
    orgId: string;
    groupId: string;
    orgPersonId: string;
    at: Temporal.Instant;
  },
): Promise<boolean> {
  await assertTenant(client, args.orgId);
  const [group] = await database(client)
    .select({
      kind: schema.personGroup.kind,
      expression: schema.personGroup.expression,
    })
    .from(schema.personGroup)
    .where(
      sql`${schema.personGroup.orgId} = ${args.orgId}::uuid and ${schema.personGroup.id} = ${args.groupId}::uuid`,
    );
  if (!group || group.kind === 'manual') return false;
  if (group.kind !== 'expression') throw new AudienceError('invalidShape');
  return isAudienceMember(client, parse(group.expression), {
    orgId: args.orgId,
    orgPersonId: args.orgPersonId,
    now: args.at,
  });
}
