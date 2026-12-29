import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { Temporal } from '@tactus/clock';
import {
  CommandForbidden,
  CommandNotFound,
  directoryListing,
  type Permissions,
} from '@tactus/commands';
import {
  rosterEntriesAt,
  activeAt,
  encodeInstant,
  schema,
  sectionSubtree,
  type DbExecutor,
  type InstantRange,
} from '@tactus/db';
import { displayName, PostalAddress, ROSTER_CATEGORIES } from '@tactus/domain';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { field } from '../fields.ts';
import type { AppEnv } from '../context.ts';
import { createOrgRoute, OrgParams, ORG_PATH_PREFIX } from '../openapi.ts';
import { orgRead, requireOrg } from '../org.ts';
import { PageQuery, page, pageSchema } from '../pagination.ts';
import { livePermissions } from '../permissions.ts';
import { problemResponses } from '../problems.ts';

const {
  orgPerson: person,
  section,
  ensemble,
  sectionAssignment: assignment,
  groupMembership,
  personGroup,
  production,
  rosterEntry,
  rosterStateDef,
  positionHolder,
  position,
} = schema;

const SectionRef = z
  .object({
    ensembleId: field(z.uuid(), section.ensembleId),
    sectionId: field(z.uuid(), section.id),
    name: field(z.string(), section.name),
    abbreviation: field(z.string().nullable(), section.abbreviation),
    color: field(
      z
        .string()
        .regex(/^#[0-9a-f]{6}$/)
        .nullable(),
      section.color,
    ),
    parentSectionId: field(z.uuid().nullable(), section.parentSectionId),
  })
  .openapi('SectionRef');

const PersonListItem = z
  .object({
    id: field(z.uuid(), person.id),
    givenName: field(z.string(), person.givenName),
    familyName: field(z.string().nullable(), person.familyName),
    preferredName: field(z.string().nullable(), person.preferredName),
    displayName: field(
      z.string(),
      person.givenName,
      person.preferredName,
      person.familyName,
    ),
    pronouns: field(z.string().nullable(), person.pronouns),
    linked: field(z.boolean(), person.personId),
    sections: z.array(SectionRef),
  })
  .openapi('PersonListItem');

export const PeoplePage = pageSchema(PersonListItem)
  .extend({
    // A parent may have no direct assignments on any page.
    sectionOptions: z
      .array(
        SectionRef.extend({
          matchingSectionIds: field(
            z.array(z.uuid()),
            section.id,
            section.parentSectionId,
          ),
        }).openapi('SectionOption'),
      )
      .optional()
      .describe(
        'First page only. Each section in ensemble and sibling order, with the IDs of itself and its descendants.',
      ),
  })
  .openapi('PeoplePage');

function range(column: AnyPgColumn) {
  return {
    from: field(z.iso.datetime(), column),
    to: field(z.iso.datetime().nullable(), column),
  };
}

export const PersonDetail = z
  .object({
    ...PersonListItem.shape,
    asOf: z.iso.datetime(),
    bio: field(z.string().nullable(), person.bio),
    personal: z
      .object({
        email: field(z.string().nullable(), person.email),
        phone: field(z.string().nullable(), person.phone),
        address: field(PostalAddress.nullable(), person.address),
        birthday: field(z.iso.date().nullable(), person.birthday),
      })
      .nullable(),
    productions: z
      .array(
        z.object({
          productionId: field(z.uuid(), production.id),
          name: field(z.string(), production.name),
          stateDefId: field(z.uuid().nullable(), rosterEntry.rosterStateDefId),
          category: field(
            z.enum(ROSTER_CATEGORIES).nullable(),
            rosterStateDef.category,
          ),
        }),
      )
      .describe('Active production entries. Empty without rosters:read.'),
    sectionHistory: z.array(
      z.object({ section: SectionRef, ...range(assignment.validDuring) }),
    ),
    groups: z.array(
      z.object({
        id: field(z.uuid(), personGroup.id),
        name: field(z.string(), personGroup.name),
        ...range(groupMembership.validDuring),
      }),
    ),
    positions: z.array(
      z.object({
        id: field(z.uuid(), position.id),
        name: field(z.string(), position.name),
        ...range(positionHolder.validDuring),
      }),
    ),
  })
  .openapi('PersonDetail');

const listPeople = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}people`,
  operationId: 'listPeople',
  tags: ['people'],
  summary: 'List people with current section assignments',
  request: { params: OrgParams, query: PageQuery },
  responses: {
    200: {
      description: 'Directory in ID order.',
      content: { 'application/json': { schema: PeoplePage } },
    },
    ...problemResponses,
  },
});

const getPerson = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}people/{orgPersonId}`,
  operationId: 'getPerson',
  tags: ['people'],
  summary: 'Get a person, section history, groups and positions',
  request: { params: OrgParams.extend({ orgPersonId: z.uuid() }) },
  responses: {
    200: {
      description: 'Profile with contact information for admins only.',
      content: { 'application/json': { schema: PersonDetail } },
    },
    ...problemResponses,
  },
});

const profile = {
  id: person.id,
  givenName: person.givenName,
  familyName: person.familyName,
  preferredName: person.preferredName,
  pronouns: person.pronouns,
  linked: sql<boolean>`${person.personId} is not null`,
};

async function sections(db: DbExecutor, orgId: string, includeOptions = false) {
  const rows = await db
    .select({
      sectionId: section.id,
      ensembleId: section.ensembleId,
      name: section.name,
      abbreviation: section.abbreviation,
      color: section.color,
      parentSectionId: section.parentSectionId,
      // One correlated query covers the full catalog on the first page.
      matchingSectionIds: includeOptions
        ? sql<string[]>`array${sectionSubtree(section.id, sql`${orgId}::uuid`)}`
        : sql<string[]>`'{}'::uuid[]`,
    })
    .from(section)
    .innerJoin(
      ensemble,
      and(eq(ensemble.orgId, orgId), eq(ensemble.id, section.ensembleId)),
    )
    .where(eq(section.orgId, orgId))
    .orderBy(
      desc(ensemble.isDefault),
      ensemble.name,
      section.sortOrder,
      section.id,
    );
  // Keep filter membership on first-page options only.
  const refs = new Map(
    rows.map((row) => [row.sectionId, SectionRef.parse(row)]),
  );
  return {
    rows: [...refs.values()],
    options: includeOptions ? rows : undefined,
    get(id: string) {
      const ref = refs.get(id);
      if (!ref) throw new CommandNotFound();
      return ref;
    },
  };
}

function visibleRange({ from, to }: InstantRange, at: Temporal.Instant) {
  return {
    from: from.toString(),
    to: to && Temporal.Instant.compare(to, at) <= 0 ? to.toString() : null,
  };
}

async function directory(
  db: DbExecutor,
  orgId: string,
  at: Temporal.Instant,
  admin: boolean,
  { cursor, limit }: z.infer<typeof PageQuery>,
) {
  const rows = await db
    .select(profile)
    .from(person)
    .where(
      and(
        eq(person.orgId, orgId),
        admin ? undefined : await directoryListing(db, orgId, at),
        cursor ? gt(person.id, cursor) : undefined,
      ),
    )
    .orderBy(person.id)
    .limit(limit + 1);
  const result = page(rows, limit, at.toString());
  const catalog = await sections(db, orgId, !cursor);
  const current = await db
    .select({ id: assignment.orgPersonId, sectionId: assignment.sectionId })
    .from(assignment)
    .where(
      and(
        eq(assignment.orgId, orgId),
        inArray(
          assignment.orgPersonId,
          result.items.map((p) => p.id),
        ),
        activeAt(assignment.validDuring, at),
      ),
    );
  const byPerson = Map.groupBy(current, (row) => row.id);
  return {
    ...result,
    sectionOptions: catalog.options,
    items: result.items.map((row) => {
      const assigned = new Set(byPerson.get(row.id)?.map((a) => a.sectionId));
      return {
        ...row,
        displayName: displayName(row),
        sections: catalog.rows.filter((ref) => assigned.has(ref.sectionId)),
      };
    }),
  };
}

async function detail(
  db: DbExecutor,
  orgId: string,
  id: string,
  at: Temporal.Instant,
  permissions: Permissions,
) {
  // A group can depend on the very roster entries this profile returns.
  // Resolve its scope at the wall clock in the same snapshot as those entries.
  const target = { kind: 'person', orgPersonId: id } as const;
  const admin = await permissions.can('admin:read');
  const where = and(
    eq(person.orgId, orgId),
    eq(person.id, id),
    admin ? undefined : await directoryListing(db, orgId, at),
  );
  if (!(await permissions.can('people:read', target))) {
    // A scoped denial must not distinguish an unlisted person from a missing
    // one. Check only visibility, without selecting any profile fields.
    const [listed] = await db
      .select({ id: person.id })
      .from(person)
      .where(where);
    if (!listed) throw new CommandNotFound();
    throw new CommandForbidden();
  }
  const [row] = await db
    .select({ ...profile, bio: person.bio })
    .from(person)
    .where(where);
  if (!row) throw new CommandNotFound();
  const [contact] = admin
    ? await db
        .select({
          email: person.email,
          phone: person.phone,
          address: person.address,
          birthday: person.birthday,
        })
        .from(person)
        .where(where)
    : [];
  const productions = (await permissions.can('rosters:read', target))
    ? await db
        .select({
          productionId: production.id,
          name: production.name,
          stateDefId: sql<string>`active.roster_state_def_id`,
          category: sql<string>`active.category`,
        })
        .from(production)
        .innerJoin(
          sql`${rosterEntriesAt(at, sql`${orgId}::uuid`)} active`,
          sql`active.production_id = ${production.id} and active.org_person_id = ${id}`,
        )
        .where(eq(production.orgId, orgId))
        .orderBy(production.name, production.id)
    : [];
  const catalog = await sections(db, orgId);
  const history = await db
    .select({
      sectionId: assignment.sectionId,
      validDuring: assignment.validDuring,
      active: activeAt(assignment.validDuring, at).mapWith(Boolean),
    })
    .from(assignment)
    .where(
      and(
        eq(assignment.orgId, orgId),
        eq(assignment.orgPersonId, id),
        sql`lower(${assignment.validDuring}) <= ${encodeInstant(at)}::timestamptz`,
      ),
    )
    .orderBy(desc(assignment.validDuring), assignment.id);
  const assigned = new Set(
    history.filter((a) => a.active).map((a) => a.sectionId),
  );

  const groups = await db
    .select({
      id: personGroup.id,
      name: personGroup.name,
      validDuring: groupMembership.validDuring,
    })
    .from(groupMembership)
    .innerJoin(
      personGroup,
      and(
        eq(personGroup.orgId, orgId),
        eq(personGroup.id, groupMembership.groupId),
      ),
    )
    .where(
      and(
        eq(groupMembership.orgId, orgId),
        eq(groupMembership.orgPersonId, id),
        activeAt(groupMembership.validDuring, at),
      ),
    )
    .orderBy(personGroup.name);
  const positions = await db
    .select({
      id: position.id,
      name: position.name,
      validDuring: positionHolder.validDuring,
    })
    .from(positionHolder)
    .innerJoin(
      position,
      and(
        eq(position.orgId, orgId),
        eq(position.id, positionHolder.positionId),
      ),
    )
    .where(
      and(
        eq(positionHolder.orgId, orgId),
        eq(positionHolder.orgPersonId, id),
        activeAt(positionHolder.validDuring, at),
      ),
    )
    .orderBy(position.name);

  const membership = ({ id, name, validDuring }: (typeof groups)[number]) => ({
    id,
    name,
    ...visibleRange(validDuring, at),
  });
  return {
    ...row,
    displayName: displayName(row),
    asOf: at.toString(),
    personal: contact
      ? { ...contact, birthday: contact.birthday?.toString() ?? null }
      : null,
    sections: catalog.rows.filter((ref) => assigned.has(ref.sectionId)),
    productions,
    sectionHistory: history.map((h) => ({
      section: catalog.get(h.sectionId),
      ...visibleRange(h.validDuring, at),
    })),
    groups: groups.map(membership),
    positions: positions.map(membership),
  };
}

export function registerPeople(app: OpenAPIHono<AppEnv>) {
  app.openapi(listPeople, async (c) => {
    const ctx = requireOrg(c);
    const result = await orgRead(c, 'people:read', async (db) => {
      const admin = await livePermissions(db, ctx).can('admin:read');
      return directory(
        db,
        ctx.org.id,
        ctx.clock.now(),
        admin,
        c.req.valid('query'),
      );
    });
    return c.json(PeoplePage.parse(result), 200);
  });
  app.openapi(getPerson, async (c) => {
    const ctx = requireOrg(c);
    const { orgPersonId } = c.req.valid('param');
    const result = await orgRead(c, 'people:read', (db) =>
      detail(
        db,
        ctx.org.id,
        orgPersonId,
        ctx.clock.now(),
        livePermissions(db, ctx),
      ),
    );
    return c.json(PersonDetail.parse(result), 200);
  });
}
