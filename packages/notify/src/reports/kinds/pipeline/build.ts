import {
  groupMembers,
  loadAudienceCatalog,
  resolveProdRef,
} from '@tactus/audience';
import type { Temporal, TimeContext } from '@tactus/clock';
import {
  decodeInstant,
  effectiveSections,
  productionFirstEvents,
  schema,
  type DbExecutor,
} from '@tactus/db';
import {
  displayName,
  PipelineView,
  type ProductionSummary,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';
import { and, eq, sql } from 'drizzle-orm';
import { orderedSections } from '../../sections.ts';

const { production, orgPerson: p, pipelineSection: s, personGroup: g } = schema;
export class UnknownPipelineEnsemble extends AppError<'Unknown pipeline ensemble'> {
  constructor() {
    super('Unknown pipeline ensemble');
  }
}

export async function pipelineHeader(
  tx: DbExecutor,
  orgId: string,
  now: Temporal.Instant,
  ensembleId?: string | null,
) {
  const catalog = await loadAudienceCatalog(tx, { orgId });
  if (ensembleId) {
    const id = ensembleId.toLowerCase();
    if (!catalog.ensembles.some((e) => e.id === id))
      throw new UnknownPipelineEnsemble();
    catalog.defaultEnsembleId = id;
  }
  async function summary(
    kind: 'current' | 'next',
  ): Promise<ProductionSummary | null> {
    const id = resolveProdRef({ kind }, { catalog, now });
    if (!id) return null;
    const anchor = catalog.productions.find((row) => row.id === id)?.anchor;
    const [row] = await tx
      .select({
        id: production.id,
        name: production.name,
        seasonId: production.seasonId,
        first: sql<string | null>`initial.starts_at::text`,
      })
      .from(production)
      .leftJoin(
        sql`${productionFirstEvents(sql`${orgId}::uuid`)} initial`,
        sql`initial.production_id=${production.id}`,
      )
      .where(and(eq(production.orgId, orgId), eq(production.id, id)));
    if (!row) return null;
    return {
      id,
      name: row.name,
      seasonId: row.seasonId,
      firstEventStartsAt: row.first
        ? decodeInstant(row.first).toString()
        : null,
      performanceStartsAt: anchor?.start.toString() ?? null,
    };
  }
  return {
    orgId,
    now,
    ensembleId: catalog.defaultEnsembleId,
    timeZone: catalog.timeZone,
    current: await summary('current'),
    next: await summary('next'),
  };
}

// Schedules check the header first so an ordinary day never loads the membership lists.
export async function pipelineWithMembers(
  tx: DbExecutor,
  {
    orgId,
    now,
    ensembleId,
    current,
    next,
  }: Awaited<ReturnType<typeof pipelineHeader>>,
): Promise<PipelineView> {
  const sections = await tx
    .select({
      groupId: s.groupId,
      name: g.name,
      emphasis: s.emphasis,
      presetKey: s.presetKey,
    })
    .from(s)
    .innerJoin(g, and(eq(g.orgId, orgId), eq(g.id, s.groupId)))
    .where(eq(s.orgId, orgId))
    .orderBy(s.sortOrder);
  const byGroup = new Map<string, Set<string>>();
  const ids = new Set<string>();
  for (const { groupId } of sections) {
    const members = await groupMembers(tx, {
      orgId,
      groupId,
      now,
      live: true,
      ...(ensembleId ? { defaultEnsembleId: ensembleId } : {}),
    });
    byGroup.set(groupId, new Set(members));
    for (const id of members) ids.add(id);
  }
  const target = next ?? current;
  const people = ids.size
    ? await tx
        .select({
          orgPersonId: p.id,
          givenName: p.givenName,
          familyName: p.familyName,
          preferredName: p.preferredName,
          sectionId: sql<string | null>`assigned.section_id`,
        })
        .from(p)
        .leftJoin(
          sql`${effectiveSections({ orgId: sql`${orgId}::uuid`, productionId: target?.id ?? sql`null::uuid` })} assigned`,
          sql`assigned.org_person_id=${p.id}`,
        )
        .where(
          and(
            eq(p.orgId, orgId),
            sql`${p.id} = any(${sql.param([...ids])}::uuid[])`,
          ),
        )
        .orderBy(p.familyName, p.givenName, p.id)
    : [];
  const refs = people.map((row) => ({
    orgPersonId: row.orgPersonId,
    displayName: displayName(row),
    sectionId: row.sectionId,
  }));
  if (refs.length && target && ensembleId) {
    const tree = await orderedSections(tx, orgId, ensembleId);
    const ranks = new Map(tree.map((s, index) => [s.sectionId, index]));
    const rank = (id: string | null) =>
      id === null ? tree.length : (ranks.get(id) ?? tree.length);
    // Stable sorting keeps the SQL name order within each section.
    refs.sort((a, b) => rank(a.sectionId) - rank(b.sectionId));
  }
  return PipelineView.parse({
    asOf: now.toString(),
    current,
    next,
    sections: sections.map((section) => ({
      ...section,
      members: refs.filter((person) =>
        byGroup.get(section.groupId)?.has(person.orgPersonId),
      ),
    })),
  });
}

export async function buildPipelineView(
  tx: DbExecutor,
  ctx: TimeContext & { orgId: string },
  { ensembleId }: { ensembleId?: string | null | undefined } = {},
) {
  return pipelineWithMembers(
    tx,
    await pipelineHeader(tx, ctx.orgId, ctx.clock.now(), ensembleId),
  );
}
