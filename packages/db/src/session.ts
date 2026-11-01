import type { Temporal } from '@tactus/clock';
import type { ClientBase } from 'pg';
import { encodeInstant } from './temporal.ts';

/** Settings that carry the tenant, actor, request, and time through a transaction (ADR-004). */
export const SESSION_SETTINGS = {
  orgId: 'tactus.org_id',
  actorKind: 'tactus.actor_kind',
  actorId: 'tactus.actor_id',
  requestId: 'tactus.request_id',
  /** A `system` actor's purpose (#114); `''` for every other kind. */
  actorPurpose: 'tactus.actor_purpose',
  /** The instant every audit row in the transaction records (#27); never the database clock. */
  now: 'tactus.now',
} as const;

/**
 * Who an audit row names (domain model §13). `anonymous` is a public, unauthenticated request;
 * `system` is a process that isn't a signed-in person (seeding, imports, jobs), named by its purpose.
 */
export const ACTOR_KINDS = [
  'person',
  'service_account',
  'credential',
  'anonymous',
  'system',
] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

/** Dot-separated lower snake case, such as `seed.synthetic` or `job.audience.refresh_org`. */
export const SYSTEM_PURPOSE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
export const MAX_SYSTEM_PURPOSE_LENGTH = 64;

/** What a `system` actor is doing; matches `SYSTEM_PURPOSE_PATTERN`, at most 64 characters. */
export type SystemPurpose = string;

export function isSystemPurpose(value: unknown): value is SystemPurpose {
  return (
    typeof value === 'string' &&
    value.length <= MAX_SYSTEM_PURPOSE_LENGTH &&
    SYSTEM_PURPOSE_PATTERN.test(value)
  );
}

export type Actor =
  | { kind: Exclude<ActorKind, 'anonymous' | 'system'>; id: string }
  | { kind: 'anonymous' }
  | { kind: 'system'; purpose: SystemPurpose };

/** Built only by `systemActor()` in `@tactus/commands/system`. */
export type SystemActor = Extract<Actor, { kind: 'system' }>;

interface BaseSessionContext {
  /**
   * The tenant, or `null` for a platform command (#28) that writes only global rows outside
   * `forOrg()`. `null` sets `''`, so `tactus_org_id()` is NULL: tenant reads return nothing and
   * tenant writes fail with `42501`, exactly as with no tenant.
   */
  orgId: string | null;
  /** From the injected `Clock`. Truncated to microseconds. */
  now: Temporal.Instant;
}

/**
 * Anonymous and system actors need a request ID, so their writes can be traced; the audit trigger
 * enforces it.
 */
export type SessionContext = BaseSessionContext &
  (
    | {
        actor: Exclude<Actor, { kind: 'anonymous' | 'system' }>;
        requestId?: string;
      }
    | { actor: SystemActor | { kind: 'anonymous' }; requestId: string }
  );

/**
 * Sets the tenant, actor, request, and time for the current transaction only (`SET LOCAL`
 * semantics), as bound parameters. Every audited write needs them (decision 4 of #27).
 */
export async function setSessionContext(
  client: ClientBase,
  ctx: SessionContext,
): Promise<void> {
  await client.query(
    `select set_config($1, $2, true), set_config($3, $4, true), set_config($5, $6, true),
       set_config($7, $8, true), set_config($9, $10, true), set_config($11, $12, true)`,
    [
      SESSION_SETTINGS.orgId,
      ctx.orgId ?? '',
      SESSION_SETTINGS.actorKind,
      ctx.actor.kind,
      SESSION_SETTINGS.actorId,
      'id' in ctx.actor ? ctx.actor.id : '',
      SESSION_SETTINGS.actorPurpose,
      ctx.actor.kind === 'system' ? ctx.actor.purpose : '',
      SESSION_SETTINGS.requestId,
      ctx.requestId ?? '',
      SESSION_SETTINGS.now,
      encodeInstant(ctx.now),
    ],
  );
}
