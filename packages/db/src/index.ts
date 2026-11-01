import type { ClientBase } from 'pg';

/** Postgres roles (ADR-021). #21 owns their definitions and grants. */
export const ROLES = {
  app: 'tactus_app',
  migrator: 'tactus_migrator',
} as const;

/** Settings that carry the tenant and actor through a transaction (ADR-004). */
export const SESSION_SETTINGS = {
  orgId: 'tactus.org_id',
  actorKind: 'tactus.actor_kind',
  actorId: 'tactus.actor_id',
  requestId: 'tactus.request_id',
} as const;

export type ActorKind = 'person' | 'service_account' | 'credential';

export interface SessionContext {
  orgId: string;
  actor: { kind: ActorKind; id: string };
  requestId?: string;
}

/** Sets the tenant and actor for the current transaction only (`SET LOCAL` semantics). */
export async function setSessionContext(
  client: ClientBase,
  ctx: SessionContext,
): Promise<void> {
  await client.query(
    'select set_config($1, $2, true), set_config($3, $4, true), set_config($5, $6, true), set_config($7, $8, true)',
    [
      SESSION_SETTINGS.orgId,
      ctx.orgId,
      SESSION_SETTINGS.actorKind,
      ctx.actor.kind,
      SESSION_SETTINGS.actorId,
      ctx.actor.id,
      SESSION_SETTINGS.requestId,
      ctx.requestId ?? '',
    ],
  );
}

export * from './conventions.ts';
export { migrate, MIGRATIONS_FOLDER } from './migrate.ts';
export * as schema from './schema/index.ts';
export * from './temporal.ts';
export { uuidv7 } from './uuid.ts';
