import { checkSchema, dataClassOf } from '@tactus/db';
import { getTableColumns } from 'drizzle-orm';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_B,
  syntheticSchema as synthetic,
  withNow,
} from './fixtures/index.ts';
import { dbTest } from './index.ts';

// Fixed, synthetic UUIDv7 values.
const PERSON = '01920000-0000-7000-8000-0000000000a1';
const PARENT_A = '01920000-0000-7000-8000-0000000000b1';
const CHILD_A = '01920000-0000-7000-8000-0000000000c1';
const CHILD_B = '01920000-0000-7000-8000-0000000000c2';
const MISSING = '01920000-0000-7000-8000-0000000000ff';

const FOREIGN_KEY_VIOLATION = '23503';

describe('the synthetic schema', () => {
  test('follows the conventions', () => {
    expect(checkSchema(synthetic)).toEqual([]);
  });

  test('uses every data class', () => {
    const classes = Object.values(synthetic).flatMap((table) =>
      Object.values(getTableColumns(table)).map(dataClassOf),
    );
    expect(new Set(classes)).toEqual(
      new Set(['directory', 'personal', 'sensitive']),
    );
  });
});

/** The synthetic tables' foreign keys; the product schema's are in the template too. */
async function foreignKeys(client: Client) {
  const { rows } = await client.query<{ name: string; definition: string }>(
    `select conname as name, pg_get_constraintdef(oid) as definition
     from pg_constraint where contype = 'f' and conrelid::regclass::text like 'synthetic\\_%'
     order by conname`,
  );
  return rows;
}

const insertChild = (
  client: Client,
  orgId: string,
  id: string,
  parentId: string,
) =>
  client.query(
    `insert into synthetic_child (org_id, id, parent_id, phone, private_note)
     values ($1, $2, $3, '555-0100', 'synthetic note')`,
    [orgId, id, parentId],
  );

dbTest(
  'Postgres enforces composite tenant references and plain global references, with RLS on',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await createSyntheticTables(migrator);
    expect(await foreignKeys(migrator)).toEqual([
      {
        name: 'synthetic_child_parent_id_fkey',
        definition:
          'FOREIGN KEY (org_id, parent_id) REFERENCES synthetic_parent(org_id, id)',
      },
      {
        name: 'synthetic_membership_parent_id_fkey',
        definition:
          'FOREIGN KEY (org_id, parent_id) REFERENCES synthetic_parent(org_id, id)',
      },
      {
        name: 'synthetic_parent_person_id_fkey',
        definition: 'FOREIGN KEY (person_id) REFERENCES synthetic_person(id)',
      },
    ]);

    await withNow(migrator, () =>
      migrator.query(
        `insert into synthetic_person (id, display_name, email)
         values ($1, 'Synthetic Person', 'person@example.test')`,
        [PERSON],
      ),
    );
    await asTenant(migrator, ORG_A, () =>
      migrator.query(
        `insert into synthetic_parent (org_id, id, person_id, label) values ($1, $2, $3, 'parent A')`,
        [ORG_A, PARENT_A, PERSON],
      ),
    );
    await expect(
      asTenant(migrator, ORG_B, () =>
        migrator.query(
          `insert into synthetic_parent (org_id, id, person_id, label) values ($1, $2, $3, 'orphan')`,
          [ORG_B, MISSING, MISSING],
        ),
      ),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });

    await asTenant(migrator, ORG_A, () =>
      insertChild(migrator, ORG_A, CHILD_A, PARENT_A),
    );
    // Referential checks bypass RLS, so org B's tenant doesn't hide the parent: the composite key
    // (org B, parent A) simply doesn't exist.
    await expect(
      asTenant(migrator, ORG_B, () =>
        insertChild(migrator, ORG_B, CHILD_B, PARENT_A),
      ),
    ).rejects.toMatchObject({
      code: FOREIGN_KEY_VIOLATION,
      constraint: 'synthetic_child_parent_id_fkey',
    });

    for (const [orgId, expected] of [
      [ORG_A, [{ org_id: ORG_A, id: CHILD_A, parent_id: PARENT_A }]],
      [ORG_B, []],
    ] as const) {
      const { rows } = await asTenant(migrator, orgId, () =>
        migrator.query('select org_id, id, parent_id from synthetic_child'),
      );
      expect(rows).toEqual(expected);
    }
  },
);
