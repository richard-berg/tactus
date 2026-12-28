import { schema, type DbExecutor } from '@tactus/db';
import { SENSITIVE_COLUMN_AREAS, type CustomValuesPatch } from '@tactus/domain';
import { and, eq, inArray } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import {
  invalidCustomField,
  validateCustomValues,
} from '../custom-fields/validate.ts';
import type { CommandTx } from '../define.ts';
import { requireOrgPerson } from '../structure/shared.ts';
import { tenantOf } from '../people/profile.ts';
import { operatorOr } from './authorize.ts';

export const administerOrg = operatorOr('admin:write');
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

// A definition's class is immutable. Fail closed on unknown keys here too:
// a concurrent define must not introduce a sensitive field between the
// permission check and validateCustomValues(). Null removals count as writes.
async function checkCustom(
  tx: CommandTx,
  ctx: HandlerContext,
  patch: CustomValuesPatch | undefined,
) {
  if (patch === undefined) return;
  const keys = Object.keys(patch).sort();
  if (!keys.length) return;
  const def = schema.customFieldDef;
  const rows = await tx
    .select({ key: def.key, dataClass: def.dataClass })
    .from(def)
    .where(
      and(
        eq(def.orgId, tenantOf(ctx)),
        eq(def.entity, 'org_person'),
        inArray(def.key, keys),
      ),
    );
  if (rows.some((row) => row.dataClass === 'sensitive')) {
    await administerOrg(tx, ctx);
    await operatorOr(
      `${SENSITIVE_COLUMN_AREAS['org_person.custom']}:read_sensitive`,
    )(tx, ctx);
  }
  if (rows.length !== keys.length) {
    // Preserve the first invalid key in validation order. Only a concurrent
    // definition could make this call succeed, so still reject the write.
    await validateCustomValues(tx, 'org_person', patch);
    const known = new Set(rows.map((row) => row.key));
    for (const key of keys) {
      if (!known.has(key)) throw invalidCustomField(key, 'unknown_key');
    }
  }
}

export async function addPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: { custom?: CustomValuesPatch | undefined },
) {
  await manageDirectory(tx, ctx);
  await checkCustom(tx, ctx, input.custom);
}

export async function editPerson(
  tx: CommandTx,
  ctx: HandlerContext,
  input: { orgPersonId: string; custom?: CustomValuesPatch | undefined },
) {
  await managePerson(tx, ctx, input);
  // Operators bypass the checker. Hide missing targets before checking a patch.
  if (input.custom !== undefined)
    await requireOrgPerson(tx, tenantOf(ctx), input.orgPersonId);
  await checkCustom(tx, ctx, input.custom);
}
