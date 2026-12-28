import { schema } from '@tactus/db';
import {
  SENSITIVE_COLUMN_AREAS,
  type CustomFieldEntity,
  type CustomValuesPatch,
} from '@tactus/domain';
import { and, eq, inArray } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import {
  invalidCustomField,
  validateCustomValues,
} from '../custom-fields/validate.ts';
import type { CommandTx } from '../define.ts';
import { tenantOf } from '../people/profile.ts';
import type { Permissions } from './checker.ts';

// A definition's class is immutable. Fail closed on unknown keys here too:
// a concurrent define must not introduce a sensitive field between the
// permission check and validateCustomValues(). Null removals count as writes.
export async function checkCustom(
  tx: CommandTx,
  ctx: HandlerContext,
  permissions: Permissions,
  entity: CustomFieldEntity,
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
        eq(def.entity, entity),
        inArray(def.key, keys),
      ),
    );
  if (rows.some((row) => row.dataClass === 'sensitive')) {
    if (entity === 'org_person') await permissions.assert('admin:write');
    await permissions.assert(
      `${SENSITIVE_COLUMN_AREAS[`${entity}.custom`]}:read_sensitive`,
    );
  }
  if (rows.length !== keys.length) {
    // Preserve the first invalid key in validation order. Only a concurrent
    // definition could make this call succeed, so still reject the write.
    await validateCustomValues(tx, entity, patch);
    const known = new Set(rows.map((row) => row.key));
    for (const key of keys) {
      if (!known.has(key)) throw invalidCustomField(key, 'unknown_key');
    }
  }
}
