// Database helpers for people and orgs (#30). Each takes any Drizzle executor (a `CommandTx`, a read
// transaction's database, or a fixture's) and binds every value.
import type { Clock, Temporal } from '@tactus/clock';
import {
  parseAudienceExpression,
  type AbsenceRounding,
  type AudienceExpression,
  type HomeRegion,
  type OrgStatus,
  type PolicyKind,
} from '@tactus/domain';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import type { DbExecutor } from './facts.ts';
import {
  org,
  orgPerson,
  orgSettings,
  personOrgLink,
  platformOperator,
  policyBinding,
} from './schema/people.ts';
import { SESSION_SETTINGS, type Actor } from './session.ts';
import { encodeInstant } from './temporal.ts';
import { uuidv7 } from './uuid.ts';

// Serialize reads of the link, sharing and override state with writes to the org's copy.
// Unlike a row lock this leaves no-op commands without an XID (invariant 41). Use at most
// 256 locks per org in a single seed or import transaction, as for RSVPs.
export async function lockOrgProfile(
  tx: DbExecutor,
  orgId: string,
  orgPersonId: string,
) {
  const scope = `tactus.org_profile:${orgId.toLowerCase()}`;
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtext(${scope}::text), hashtext(${orgPersonId.toLowerCase()}::text) & 255)
  `);
}

/** The current tenant, `tactus.org_id`, as the RLS policy reads it. */
const currentOrgId = sql`public.tactus_org_id()`;

export interface Org {
  id: string;
  slug: string;
  name: string;
  status: OrgStatus;
  homeRegion: HomeRegion;
  timeZone: string;
  locale: string;
}

export interface OrgSettings {
  rsvpPartialEnabled: boolean;
  rsvpVirtualEnabled: boolean;
  leaveApprovalRequired: boolean;
  absenceRounding: AbsenceRounding;
  /** The position members' "Get help" reaches (#35), or null. */
  helpPositionId: string | null;
  /** The org's leave attendance value (#117), an `excused` one, or null. */
  leaveAttendanceValueId: string | null;
}

/** No tenant is set, or the tenant's org (or its settings row) doesn't exist. */
export class NoCurrentOrgError extends Error {
  override readonly name = 'NoCurrentOrgError';
  constructor() {
    super('No tenant is set, or its org does not exist');
  }
}

/** The current tenant's org (`tactus.org_id`). Throws `NoCurrentOrgError` if no tenant is set or the org doesn't exist. */
export async function getOrg(db: DbExecutor): Promise<Org> {
  const [row] = await db
    .select({
      id: org.id,
      slug: org.slug,
      name: org.name,
      status: org.status,
      homeRegion: org.homeRegion,
      timeZone: org.timeZone,
      locale: org.locale,
    })
    .from(org)
    .where(eq(org.id, currentOrgId));
  if (!row) throw new NoCurrentOrgError();
  return {
    ...row,
    status: row.status as OrgStatus,
    homeRegion: row.homeRegion as HomeRegion,
  };
}

export interface OrgLifecycle {
  status: OrgStatus;
  wentLiveAt: Temporal.Instant | null;
}

/**
 * The current tenant's lifecycle (#58). With `lock: 'share'`, reads the org row FOR SHARE, so a
 * concurrent org.go_live (FOR UPDATE) waits until the caller's transaction ends, and vice versa.
 * With no tenant set it throws `NoCurrentOrgError`, like getOrg().
 */
export async function getOrgLifecycle(
  db: DbExecutor,
  options: { lock?: 'share' | 'none' } = {},
): Promise<OrgLifecycle> {
  const query = db
    .select({ status: org.status, wentLiveAt: org.wentLiveAt })
    .from(org)
    .where(eq(org.id, currentOrgId));
  const [row] =
    options.lock === 'share' ? await query.for('share') : await query;
  if (!row) throw new NoCurrentOrgError();
  return { status: row.status as OrgStatus, wentLiveAt: row.wentLiveAt };
}

/** The current tenant's settings. Throws `NoCurrentOrgError` if no tenant is set or it has no settings row. */
export async function getOrgSettings(
  db: Pick<DbExecutor, 'select'>,
): Promise<OrgSettings> {
  const [row] = await db
    .select({
      rsvpPartialEnabled: orgSettings.rsvpPartialEnabled,
      rsvpVirtualEnabled: orgSettings.rsvpVirtualEnabled,
      leaveApprovalRequired: orgSettings.leaveApprovalRequired,
      absenceRounding: orgSettings.absenceRounding,
      helpPositionId: orgSettings.helpPositionId,
      leaveAttendanceValueId: orgSettings.leaveAttendanceValueId,
    })
    .from(orgSettings)
    .where(eq(orgSettings.orgId, currentOrgId));
  if (!row) throw new NoCurrentOrgError();
  return { ...row, absenceRounding: row.absenceRounding as AbsenceRounding };
}

/** The current tenant's parsed binding, or null; no tenant (or org) is an error. */
export async function getPolicyAudience(
  db: DbExecutor,
  policy: PolicyKind,
): Promise<AudienceExpression | null> {
  const [row] = await db
    .select({ audience: policyBinding.audience })
    .from(org)
    .leftJoin(
      policyBinding,
      and(
        eq(policyBinding.orgId, org.id),
        eq(policyBinding.orgId, currentOrgId),
        eq(policyBinding.policy, policy),
      ),
    )
    .where(eq(org.id, currentOrgId));
  if (!row) throw new NoCurrentOrgError();
  if (row.audience === null) return null;
  const parsed = parseAudienceExpression(row.audience);
  if (!parsed.ok) throw new TypeError('Stored policy audience is invalid');
  return parsed.value;
}

/**
 * For routing (#72): the org with this slug, or null. Global; needs no tenant. The API addresses
 * orgs by ID (S5); slugs are for web URLs only.
 */
export async function findOrgBySlug(
  db: DbExecutor,
  slug: string,
): Promise<{
  id: string;
  slug: string;
  name: string;
  status: OrgStatus;
} | null> {
  const [row] = await db
    .select({ id: org.id, slug: org.slug, name: org.name, status: org.status })
    .from(org)
    .where(eq(org.slug, slug));
  return row ? { ...row, status: row.status as OrgStatus } : null;
}

/**
 * Shared by synthetic seeding, snapshot export and preview mail. An empty database qualifies
 * only when the caller can see the whole global table. Unknown statuses and NULLs fail closed.
 */
export function syntheticOrgsOnly(): SQL<boolean> {
  return sql<boolean>`(
    not pg_catalog.row_security_active('public.org'::regclass)
    and not exists (
      select 1 from public.org
      where (
        pg_catalog.starts_with(slug::text collate "C", 'synthetic-')
        and status::text collate "C" = 'evaluation'
      ) is not true
    )
  )`;
}

/**
 * For #144's `listMyOrgs` and #115: the orgs a person is linked to, from `person_org_link`, in org
 * ID order. Never return another person's links from an endpoint: they reveal memberships.
 */
export async function orgsOfPerson(
  db: DbExecutor,
  personId: string,
): Promise<{ orgId: string; orgPersonId: string }[]> {
  return db
    .select({
      orgId: personOrgLink.linkedOrgId,
      orgPersonId: personOrgLink.orgPersonId,
    })
    .from(personOrgLink)
    .where(eq(personOrgLink.personId, personId))
    .orderBy(personOrgLink.linkedOrgId);
}

/** The actor's own OrgPerson in the current tenant, or null for non-person actors and unlinked people. */
export async function actorOrgPersonId(
  db: DbExecutor,
  ctx: { actor: Actor },
): Promise<string | null> {
  if (ctx.actor.kind !== 'person') return null;
  const [row] = await db
    .select({ id: orgPerson.id })
    .from(orgPerson)
    .where(
      and(
        eq(orgPerson.orgId, currentOrgId),
        eq(orgPerson.personId, ctx.actor.id),
      ),
    );
  return row?.id ?? null;
}

/** Whether `actor` is a person with a `platform_operator` row (ADR-029, C9). */
export async function isPlatformOperator(
  db: DbExecutor,
  actor: Actor,
): Promise<boolean> {
  if (actor.kind !== 'person') return false;
  const [row] = await db
    .select({ id: platformOperator.id })
    .from(platformOperator)
    .where(eq(platformOperator.personId, actor.id));
  return row !== undefined;
}

/**
 * Makes `personId` a platform operator, as the migrator (`db:grant-operator`; the app can't write
 * `platform_operator`). In one transaction with `tactus.now` from `clock`, so the write is audited
 * at that instant. Does nothing if the person already is one. Rejects if the person doesn't exist.
 */
export async function grantPlatformOperator(
  migrator: Client | PoolClient,
  clock: Clock,
  personId: string,
): Promise<void> {
  const now = clock.now();
  await migrator.query('begin');
  try {
    await migrator.query('select set_config($1, $2, true)', [
      SESSION_SETTINGS.now,
      encodeInstant(now),
    ]);
    await drizzle({ client: migrator })
      .insert(platformOperator)
      .values({ id: uuidv7(clock), personId, grantedAt: now })
      .onConflictDoNothing({ target: platformOperator.personId });
    await migrator.query('commit');
  } catch (error) {
    await migrator.query('rollback').catch(() => undefined);
    throw error;
  }
}
