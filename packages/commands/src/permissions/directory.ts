import type { DbExecutor } from '@tactus/db';
import type { CustomValuesPatch } from '@tactus/domain';
import type { HandlerContext } from '../context.ts';
import type { CommandTx } from '../define.ts';
import { operatorOr, operatorOrCheck } from './authorize.ts';
import { checkCustom } from './custom.ts';

export const administerOrg = operatorOr('admin:write');
export const manageTemplates = operatorOr('comms:write');
export const manageDirectory = operatorOr('people:write');

export function managePerson(
  tx: DbExecutor,
  ctx: HandlerContext,
  input: { orgPersonId: string },
) {
  return operatorOr('people:write', {
    kind: 'person',
    orgPersonId: input.orgPersonId,
  })(tx, ctx);
}

export function addPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: { custom?: CustomValuesPatch | undefined },
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    await permissions.assert('people:write');
    await checkCustom(tx, ctx, permissions, 'org_person', input.custom);
  });
}

export function editPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: { orgPersonId: string; custom?: CustomValuesPatch | undefined },
) {
  return operatorOrCheck(tx, ctx, async (permissions) => {
    await permissions.assert('people:write', {
      kind: 'person',
      orgPersonId: input.orgPersonId,
    });
    await checkCustom(tx, ctx, permissions, 'org_person', input.custom);
  });
}
