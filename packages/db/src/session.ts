import type { Temporal } from '@tactus/clock';
import type { ClientBase } from 'pg';
import { encodeInstant } from './temporal.ts';

/** Settings that carry the tenant, actor, request, and time through a transaction (ADR-004). */
export const SESSION_SETTINGS = {
  orgId: 'tactus.org_id',
  actorKind: 'tactus.actor_kind',
  actorId: 'tactus.actor_id',
  requestId: 'tactus.request_id',
  /** The instant every audit row in the transaction records (#27); never the database clock. */
  now: 'tactus.now',
} as const;

/** Who an audit row names (domain model §13). `anonymous` is a public, unauthenticated request. */
export const ACTOR_KINDS = [
  'person',
  'service_account',
  'credential',
  'anonymous',
] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export type Actor =
  { kind: Exclude<ActorKind, 'anonymous'>; id: string } | { kind: 'anonymous' };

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

/** An anonymous actor needs a request ID, so its writes can be traced; the audit trigger enforces it. */
export type SessionContext = BaseSessionContext &
  (
    | { actor: Exclude<Actor, { kind: 'anonymous' }>; requestId?: string }
    | { actor: { kind: 'anonymous' }; requestId: string }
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
       set_config($7, $8, true), set_config($9, $10, true)`,
    [
      SESSION_SETTINGS.orgId,
      ctx.orgId ?? '',
      SESSION_SETTINGS.actorKind,
      ctx.actor.kind,
      SESSION_SETTINGS.actorId,
      'id' in ctx.actor ? ctx.actor.id : '',
      SESSION_SETTINGS.requestId,
      ctx.requestId ?? '',
      SESSION_SETTINGS.now,
      encodeInstant(ctx.now),
    ],
  );
}
