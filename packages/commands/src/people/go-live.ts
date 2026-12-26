// `org.go_live` (#58): the one-way move from evaluation to live, gated by GO_LIVE_GATES (R8).
import type { Temporal } from '@tactus/clock';
import { schema, truncateInstant } from '@tactus/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { GO_LIVE_GATES, type GoLiveGate } from './go-live-gates.ts';
import { operatorOnly } from './policies.ts';
import { tenantOf } from './profile.ts';

const { org } = schema;

export const GoLiveInput = z.object({
  /**
   * The org's slug, typed back exactly. Not `OrgSlug`, so a mistyped confirmation is a rejection,
   * not a validation error.
   */
  confirmSlug: z.string().min(1).max(40),
});
export type GoLiveInput = z.infer<typeof GoLiveInput>;

export interface GoLiveOptions {
  readonly gates: readonly GoLiveGate[];
}

/**
 * Moves the tenant's org from `evaluation` to `live`, if the caller typed its slug exactly and every
 * gate is satisfied. Emits `org.went_live`. A second go-live is rejected, never a no-op.
 */
export async function goLive(
  tx: CommandTx,
  ctx: HandlerContext,
  input: GoLiveInput,
  options: GoLiveOptions,
): Promise<{ wentLiveAt: Temporal.Instant }> {
  const orgId = tenantOf(ctx);
  const [current] = await tx
    .select({ slug: org.slug, status: org.status })
    .from(org)
    .where(eq(org.id, orgId))
    .for('update');
  if (!current) throw new CommandNotFound();
  if (current.status === 'live') {
    throw new CommandRejected('org_already_live', { status: 409 });
  }
  if (input.confirmSlug !== current.slug) {
    throw new CommandRejected('confirmation_mismatch', { status: 422 });
  }
  const unmet = options.gates
    .filter((gate) => !gate.satisfied)
    .map((gate) => gate.id);
  if (unmet.length > 0) {
    throw new CommandRejected('go_live_gated', {
      status: 409,
      problemDetails: { gates: unmet },
    });
  }
  const wentLiveAt = truncateInstant(ctx.now);
  await tx
    .update(org)
    .set({ status: 'live', wentLiveAt })
    .where(eq(org.id, orgId));
  await tx.emit({ type: 'org.went_live', orgId });
  return { wentLiveAt };
}

/**
 * Builds `org.go_live` with a gate list; the registered command uses `GO_LIVE_GATES`. #41's seeding
 * calls `goLive()` directly, because a synthetic live org is not a real go-live.
 */
export function makeGoLiveCommand(options: GoLiveOptions) {
  return defineCommand({
    type: 'org.go_live',
    scope: 'org',
    input: GoLiveInput,
    authorize: (tx, ctx) => operatorOnly(tx, ctx),
    handler: (tx, ctx, input) => goLive(tx, ctx, input, options),
  });
}

/** The registered go-live command: R8 gates every #88 feature. */
export const goLiveCommand = makeGoLiveCommand({ gates: GO_LIVE_GATES });
