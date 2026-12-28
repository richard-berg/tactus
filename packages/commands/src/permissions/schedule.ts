import { schema } from '@tactus/db';
import type {
  UpdateProductionInput,
  TransitionProductionInput,
  UpdateEventInput,
  SetEventStatusInput,
  SetRosterStateInput,
  SetRosterSectionOverrideInput,
  CustomValuesPatch,
  CreateProductionInput,
  CreateEventInput,
  SetRosterEventOverrideInput,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import type { CommandTx } from '../define.ts';
import { CommandNotFound } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { lockEventProduction } from '../schedule/shared.ts';
import { operatorOr, operatorOrCheck, type Policy } from './authorize.ts';
import type { Target } from './checker.ts';
import { checkCustom } from './custom.ts';

interface SchedulePatch {
  custom?: CustomValuesPatch | undefined;
}

function parent(productionId: string | null | undefined): Target {
  return productionId == null
    ? { kind: 'org' }
    : { kind: 'production', productionId };
}

export function addProduction(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateProductionInput,
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    await permissions.assert('schedule:write');
    await checkCustom(tx, ctx, permissions, 'production', input.custom);
  });
}

function manageProduction(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SchedulePatch & { productionId: string },
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    await permissions.assert('schedule:write', parent(input.productionId));
    await checkCustom(tx, ctx, permissions, 'production', input.custom);
  });
}

export function addEvent(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateEventInput,
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    await permissions.assert('schedule:write', parent(input.productionId));
    await checkCustom(tx, ctx, permissions, 'event', input.custom);
  });
}

function manageEvent(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SchedulePatch & {
    eventId: string;
    productionId?: string | null | undefined;
  },
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    const { eventId, productionId } = input;
    // Acquire the final mode before resolving the source. Two moves must
    // never both hold a shared lock and try to upgrade it.
    await lockEventProduction(
      tx,
      tenantOf(ctx),
      eventId,
      productionId === undefined ? 'shared' : 'exclusive',
    );
    await permissions.assert('schedule:write', { kind: 'event', eventId });
    // A move also needs permission to create events at the destination.
    if (productionId !== undefined)
      await permissions.assert('schedule:write', parent(productionId));
    await checkCustom(tx, ctx, permissions, 'event', input.custom);
  });
}

function manageRoster(
  tx: CommandTx,
  ctx: HandlerContext,
  input: { productionId: string },
) {
  return operatorOr('rosters:write', {
    kind: 'production',
    productionId: input.productionId,
  })(tx, ctx);
}

export function manageEventOverride(
  tx: CommandTx,
  ctx: HandlerContext,
  { eventId }: SetRosterEventOverrideInput,
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    const orgId = tenantOf(ctx);
    await lockEventProduction(tx, orgId, eventId, 'shared');
    const { event } = schema;
    const [row] = await tx
      .select({ productionId: event.productionId })
      .from(event)
      .where(and(eq(event.orgId, orgId), eq(event.id, eventId)));
    if (!row) throw new CommandNotFound();
    // Leave event_not_in_production to the handler for an org-wide writer.
    await permissions.assert('rosters:write', parent(row.productionId));
  });
}

export const editProduction: Policy<UpdateProductionInput> = manageProduction;
export const changeProductionState: Policy<TransitionProductionInput> =
  manageProduction;
export const editEvent: Policy<UpdateEventInput> = manageEvent;
export const changeEventStatus: Policy<SetEventStatusInput> = manageEvent;
export const changeRosterState: Policy<SetRosterStateInput> = manageRoster;
export const manageSectionOverride: Policy<SetRosterSectionOverrideInput> =
  manageRoster;
