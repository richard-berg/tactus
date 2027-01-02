// Offline #84 authorization boundary. The trusted caller authenticates the
// token and reloads both the credential and its owner for every request.
import { Temporal, type Clock } from '@tactus/clock';
import type { Permissions, Target } from '@tactus/commands';
import { DATA_CLASSES, type DataClass } from '@tactus/db';
import {
  ACCESS,
  AREAS,
  attendanceRecorded,
  DomainEventEnvelope,
  rsvpChanged,
  type Access,
  type Area,
  type Capability,
} from '@tactus/domain';
import { z } from 'zod';
import type {
  createPostgresRateLimiter,
  RateLimitPolicy,
} from '../rate-limit/index.ts';

const id = z.uuid().toLowerCase();
const scope = z.templateLiteral([z.enum(AREAS), ':', z.enum(ACCESS)]);
const credential = z.strictObject({
  id,
  kind: z.enum(['pat', 'service_account']),
  orgId: id,
  ownerId: id,
  scopes: z.array(scope).max(AREAS.length * ACCESS.length),
  ceiling: z.enum(DATA_CLASSES),
  expiresAt: z.instanceof(Temporal.Instant).nullable(),
  revokedAt: z.null(),
});

interface Context {
  wallClock: Clock;
  orgId: string;
  credentialId: string;
  load(orgId: string, credentialId: string): Promise<unknown>;
  permissions(
    orgId: string,
    owner: { kind: 'pat' | 'service_account'; ownerId: string },
  ): Promise<Pick<Permissions, 'can'>>;
  limiter: Pick<
    ReturnType<typeof createPostgresRateLimiter>,
    'consumeWithRefill'
  >;
  limits: Record<
    'credential' | 'org',
    Pick<RateLimitPolicy, 'capacity' | 'refillPerHour'>
  >;
}

interface Request {
  area: Area;
  access: Access;
  target: Target;
  dataClass: DataClass;
}

const denied = { status: 'denied' } as const;

/** Scope and classification can only narrow the current target-specific grants.
 * Charge each admitted attempt against both existing pseudonymous buckets. */
export async function admitCredential(ctx: Context, request: Request) {
  const org = id.safeParse(ctx.orgId);
  const key = id.safeParse(ctx.credentialId);
  if (!org.success || !key.success) return denied;
  try {
    const parsed = credential.safeParse(await ctx.load(org.data, key.data));
    if (!parsed.success) return denied;
    const current = parsed.data;
    const { area, access, target, dataClass } = request;
    if (
      current.id !== key.data ||
      current.orgId !== org.data ||
      DATA_CLASSES.indexOf(dataClass) < 0 ||
      DATA_CLASSES.indexOf(dataClass) > DATA_CLASSES.indexOf(current.ceiling) ||
      (dataClass === 'sensitive' && access === 'read') ||
      (access === 'read_sensitive' && dataClass !== 'sensitive')
    )
      return denied;
    const capability: Capability = `${area}:${access}`;
    if (!current.scopes.includes(capability)) return denied;
    const expired = () =>
      current.expiresAt !== null &&
      Temporal.Instant.compare(ctx.wallClock.now(), current.expiresAt) >= 0;
    if (expired()) return denied;
    const owner = await ctx.permissions(org.data, {
      kind: current.kind,
      ownerId: current.ownerId,
    });
    if (!(await owner.can(capability, target))) return denied;
    // W6 restricts personal profiles to org-wide administrators. Check both
    // sides of the intersection even for a target-specific people grant.
    if (
      area === 'people' &&
      access !== 'write' &&
      dataClass === 'personal' &&
      (!current.scopes.includes('admin:read') ||
        !(await owner.can('admin:read')))
    )
      return denied;
    let credentialWait = 0;
    for (const bucket of ['credential', 'org'] as const) {
      const policy = { ...ctx.limits[bucket], name: 'api.' + bucket };
      // Permission checks and charges can each outlive the grant. Never
      // start another debit or expose a refusal after the expiry boundary.
      if (expired()) return denied;
      const {
        allowed,
        limit,
        remaining,
        retryAfterSeconds,
        nextChargeSeconds,
      } = await ctx.limiter.consumeWithRefill(
        policy,
        bucket === 'credential' ? org.data + ':' + current.id : org.data,
      );
      if (expired()) return denied;
      if (!allowed)
        return {
          status: 'limited',
          policy,
          decision: {
            allowed,
            limit,
            remaining,
            // An org refusal can follow a successful last credential debit.
            retryAfterSeconds: Math.max(credentialWait, retryAfterSeconds),
          },
        } as const;
      if (bucket === 'credential') credentialWait = nextChargeSeconds;
    }
    return { status: 'allowed' } as const;
  } catch {
    return denied;
  }
}

const events = z.discriminatedUnion('type', [
  rsvpChanged.schema,
  attendanceRecorded.schema,
]);
const subscription = z.strictObject({
  orgId: id,
  credentialId: id,
  active: z.literal(true),
  events: z.array(z.enum([rsvpChanged.type, attendanceRecorded.type])),
});

/** Project only explicitly public fields, including on replay. No HTTP or
 * delivery side effects. Internal event types and payload extensions stay private. */
export async function projectParticipationWebhook(
  ctx: Context,
  endpoint: unknown,
  row: unknown,
) {
  const hook = subscription.safeParse(endpoint);
  const envelope = DomainEventEnvelope.safeParse(row);
  if (!hook.success || !envelope.success) return null;
  const { orgId, credentialId } = hook.data;
  const event = envelope.data;
  if (
    orgId !== ctx.orgId.toLowerCase() ||
    credentialId !== ctx.credentialId.toLowerCase() ||
    orgId !== event.orgId.toLowerCase() ||
    event.source === 'import'
  )
    return null;
  const parsed = events.safeParse({ ...event.payload, type: event.type });
  if (
    !parsed.success ||
    parsed.data.source === 'import' ||
    !hook.data.events.includes(parsed.data.type)
  )
    return null;
  const change = parsed.data;
  const decision = await admitCredential(ctx, {
    area: 'attendance',
    access: 'read',
    dataClass: 'directory',
    target: { kind: 'event', eventId: change.eventId },
  });
  if (decision.status !== 'allowed') return null;
  return {
    id: event.id,
    orgId,
    type: change.type,
    occurredAt: event.occurredAt,
    actorId: event.actor?.id ?? null,
    eventId: change.eventId,
    orgPersonId: change.orgPersonId,
    summary:
      change.type === 'rsvp.changed'
        ? { answer: change.to }
        : { category: change.to.category },
  };
}
