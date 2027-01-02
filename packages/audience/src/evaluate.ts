import type { Temporal } from '@tactus/clock';
import {
  DATA_CLASSES,
  type DbExecutor,
  decodeInstant,
  decodePlainDate,
  getOrgSettings,
  productionAnchors,
  productionSpans,
  schema,
  SESSION_SETTINGS,
} from '@tactus/db';
import {
  AUDIENCE_LIMITS,
  ATTENDANCE_CATEGORIES,
  CUSTOM_FIELD_TYPES,
  PRODUCTION_STATES,
  ROSTER_CATEGORIES,
  parseAudienceExpression,
  type AudienceExpression,
} from '@tactus/domain';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pg-proxy';
import type { ClientBase } from 'pg';
import { compileAudience, compileExplanation } from './compile.ts';
import { resolveAudience } from './resolve.ts';
import { AudienceError, type AudienceCatalog } from './types.ts';
import { kindNodes } from './walk.ts';

export interface EvaluationContext {
  orgId: string;
  now: Temporal.Instant;
  subject?: { productionId: string };
  /** Override only the default for relative references in a live report. */
  defaultEnsembleId?: string;
}

export type AudienceCatalogReader = Pick<DbExecutor, 'select'>;
/** A command's transaction, or any Drizzle executor on the tenant's connection. */
export type AudienceExecutor = Pick<DbExecutor, 'select' | 'execute'>;

// pg-proxy supports ClientBase without pretending it is a PoolClient. Only SELECT builders use it;
// date projections are text so pg never constructs Date values before the Temporal codecs run.
export function database(client: ClientBase) {
  return drizzle(async (text: string, params: unknown[]) => {
    const result = await client.query<unknown[]>({
      text,
      values: params,
      rowMode: 'array',
    });
    return { rows: result.rows };
  });
}

export async function assertTenant(
  client: ClientBase | AudienceCatalogReader,
  orgId: string,
): Promise<void> {
  const db: AudienceCatalogReader =
    'select' in client ? client : database(client);
  const [row] = await db
    .select({
      orgId: sql<
        string | null
      >`current_setting(${SESSION_SETTINGS.orgId}::text, true)`,
    })
    .from(sql`(select 1) audience_context`);
  // The session setting preserves the caller's spelling. PostgreSQL
  // returns UUID columns in lower case. An absent or cleared tenant fails.
  if (!row?.orgId || row.orgId.toLowerCase() !== orgId.toLowerCase())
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
  client: ClientBase | AudienceCatalogReader,
  args: { orgId: string; expr?: AudienceExpression },
): Promise<AudienceCatalog> {
  await assertTenant(client, args.orgId);
  const roots = args.expr === undefined ? [] : [parse(args.expr)];
  const db: AudienceCatalogReader =
    'select' in client ? client : database(client);
  const tenant = sql`${args.orgId}::uuid`;
  const [org] = await db
    .select({ timeZone: schema.org.timeZone })
    .from(schema.org)
    .where(eq(schema.org.id, args.orgId));
  if (!org) throw new AudienceError('unknownReference');
  const { absenceRounding } = await getOrgSettings(db);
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
  const eventIds = new Set<string>();
  const groups: AudienceCatalog['groups'][number][] = [];
  let pending = roots;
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
        if (node.kind === 'attended' && typeof node.event === 'string')
          eventIds.add(node.event);
        if (
          (node.kind === 'rsvp' || node.kind === 'notResponded') &&
          node.target &&
          typeof node.target === 'object' &&
          'event' in node.target &&
          typeof node.target.event === 'string'
        )
          eventIds.add(node.target.event);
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
  const productionRows = await db
    .select({
      id: schema.production.id,
      ensembleId: schema.production.ensembleId,
      seasonId: schema.production.seasonId,
      state: schema.production.state,
      spanFrom: sql<string | null>`aud_span.starts_at::text`,
      spanTo: sql<string | null>`aud_span.ends_at::text`,
      anchorEvent: sql<string | null>`aud_anchor.event_id`,
      anchorStart: sql<string | null>`aud_anchor.starts_at::text`,
      anchorEnd: sql<string | null>`aud_anchor.ends_at::text`,
    })
    .from(schema.production)
    .leftJoin(
      sql`${productionSpans(tenant)} aud_span`,
      sql`aud_span.production_id = ${schema.production.id}`,
    )
    .leftJoin(
      sql`${productionAnchors(tenant)} aud_anchor`,
      sql`aud_anchor.production_id = ${schema.production.id}`,
    )
    .where(sql`${schema.production.orgId} = ${tenant}`);
  const productions: AudienceCatalog['productions'][number][] = [];
  for (const row of productionRows) {
    const state = PRODUCTION_STATES.find((state) => state === row.state);
    if (
      !state ||
      (row.spanFrom === null) !== (row.spanTo === null) ||
      (row.anchorEvent === null) !== (row.anchorStart === null) ||
      (row.anchorEvent === null) !== (row.anchorEnd === null)
    )
      throw new AudienceError('invalidShape');
    productions.push({
      id: row.id,
      ensembleId: row.ensembleId,
      seasonId: row.seasonId,
      state,
      span:
        row.spanFrom !== null && row.spanTo !== null
          ? { from: decodeInstant(row.spanFrom), to: decodeInstant(row.spanTo) }
          : null,
      anchor:
        row.anchorEvent !== null &&
        row.anchorStart !== null &&
        row.anchorEnd !== null
          ? {
              eventId: row.anchorEvent,
              start: decodeInstant(row.anchorStart),
              end: decodeInstant(row.anchorEnd),
            }
          : null,
    });
  }
  const events = eventIds.size
    ? await db
        .select({ id: schema.event.id })
        .from(schema.event)
        .where(
          sql`${schema.event.orgId} = ${tenant} and ${schema.event.id} = any(${sql.param([...eventIds])}::uuid[])`,
        )
    : [];
  const rosterRows = await db
    .select({
      id: schema.rosterStateDef.id,
      category: schema.rosterStateDef.category,
    })
    .from(schema.rosterStateDef)
    .where(sql`${schema.rosterStateDef.orgId} = ${tenant}`);
  const rosterStateDefs = rosterRows.map((row) => {
    const category = ROSTER_CATEGORIES.find(
      (category) => category === row.category,
    );
    if (!category) throw new AudienceError('invalidShape');
    return { id: row.id, category };
  });
  const attendanceRows = await db
    .select({
      id: schema.attendanceValueDef.id,
      category: schema.attendanceValueDef.category,
    })
    .from(schema.attendanceValueDef)
    .where(sql`${schema.attendanceValueDef.orgId} = ${tenant}`);
  const attendanceValueDefs = attendanceRows.map((row) => {
    const category = ATTENDANCE_CATEGORIES.find(
      (category) => category === row.category,
    );
    if (!category) throw new AudienceError('invalidShape');
    return { id: row.id, category };
  });
  return {
    orgId: args.orgId,
    timeZone: org.timeZone,
    absenceRounding,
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
    productions,
    events,
    rosterStateDefs,
    attendanceValueDefs,
  };
}

async function resolveForEvaluation(
  client: ClientBase | AudienceExecutor,
  expr: AudienceExpression,
  ctx: EvaluationContext,
) {
  const catalog = await loadAudienceCatalog(client, { orgId: ctx.orgId, expr });
  if (ctx.defaultEnsembleId) catalog.defaultEnsembleId = ctx.defaultEnsembleId;
  return resolveAudience(expr, {
    catalog,
    now: ctx.now,
    ...(ctx.subject ? { subject: ctx.subject } : {}),
  });
}

export interface AudienceExplanation {
  matched: boolean;
  /** Depth-first input order, including failed branches. */
  leaves: { matched: boolean }[];
}

/** Caller must be authorized to inspect each operand for this person,
 * not just the final membership decision. An invisible person returns null. */
export async function explainAudience(
  client: ClientBase | AudienceExecutor,
  expr: AudienceExpression,
  ctx: EvaluationContext & { orgPersonId: string },
): Promise<AudienceExplanation | null> {
  const resolved = await resolveForEvaluation(client, expr, ctx);
  const query = compileExplanation(resolved, ctx);
  type Row = { matched: boolean; leaves: boolean[] };
  const result =
    'select' in client
      ? await client.execute<Row>(query.query)
      : await client.query<Row>(query.text, query.params);
  const row = result.rows[0];
  if (!row) return null;
  return {
    matched: row.matched,
    leaves: row.leaves.map((matched) => ({ matched })),
  };
}

async function evaluate(
  client: ClientBase | AudienceExecutor,
  expr: AudienceExpression,
  ctx: EvaluationContext,
  orgPersonId?: string,
): Promise<string[]> {
  const resolved = await resolveForEvaluation(client, expr, ctx);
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
  const result =
    'select' in client
      ? await client.execute<{ org_person_id: string }>(query.query)
      : await client.query<{ org_person_id: string }>(query.text, query.params);
  return result.rows.map((row) => row.org_person_id);
}

export function evaluateAudience(
  client: ClientBase | AudienceExecutor,
  expr: AudienceExpression,
  ctx: EvaluationContext,
): Promise<string[]> {
  return evaluate(client, expr, ctx);
}

export async function isAudienceMember(
  client: ClientBase | AudienceExecutor,
  expr: AudienceExpression,
  ctx: EvaluationContext & { orgPersonId: string },
): Promise<boolean> {
  return (await evaluate(client, expr, ctx, ctx.orgPersonId)).length > 0;
}

export async function isInExpressionGroup(
  client: ClientBase | AudienceExecutor,
  args: {
    orgId: string;
    groupId: string;
    orgPersonId: string;
    at: Temporal.Instant;
  },
): Promise<boolean> {
  await assertTenant(client, args.orgId);
  const db: AudienceCatalogReader =
    'select' in client ? client : database(client);
  const [group] = await db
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
