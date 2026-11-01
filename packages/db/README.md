# @tactus/db

The Drizzle schema, its migrations, and the table conventions every table follows ([ADR-004](../../docs/technical-design.md#adr-004-database-postgres-17-shared-schema-multi-tenancy), [ADR-017](../../docs/technical-design.md#adr-017-data-classification-and-gdpr-baseline-revised-2026-10-10), [domain model conventions](../../docs/domain-model.md#conventions-apply-to-every-table)).

## Commands

Run these from the repo root.

| Command                                                       | What it does                                                                                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @tactus/db db:generate`                        | Writes a SQL migration to [`migrations/`](migrations) for whatever changed in [`src/schema`](src/schema). Commit what it writes. |
| `pnpm --filter @tactus/db db:generate --custom --name <name>` | Writes an empty migration for SQL that Drizzle can't express, such as triggers or RLS policies.                                  |
| `pnpm --filter @tactus/db db:check`                           | Checks the migration history for consistency.                                                                                    |
| `DATABASE_URL=… pnpm --filter @tactus/db db:migrate`          | Applies pending migrations to `DATABASE_URL`. Connect as the migrator role.                                                      |

In code, `migrate(client)` applies pending migrations through the given `pg` client and rejects if one fails. Applied migrations are recorded in `drizzle.__drizzle_migrations`, so running it again does nothing. The test harness ([`@tactus/test-db`](../test-db)) uses it to build its template database.

`migrations/` needs the operator's review (CODEOWNERS). Don't edit a migration once it's merged; add a new one. [`src/schema.test.ts`](src/schema.test.ts) fails when the schema has changes that no migration covers.

## Declaring tables

Export every table from [`src/schema/index.ts`](src/schema/index.ts), declared with one of two helpers:

- `tenantTable(name, columns, extraConfig?)` declares a table scoped to one org. It adds `org_id` and `id` and makes `(org_id, id)` the primary key.
- `globalTable(name, columns, extraConfig?)` declares a table outside tenant scope, such as `person`. It adds `id` as the primary key.

Wrap every column in `dataClass()` with its ADR-017 class: `directory`, `personal`, or `sensitive`. Nothing has a default; an unclassified column is a type error. The keys the helpers add are `directory`.

In `extraConfig`:

- `tenantForeignKey(t, { columns, foreignTable })` references another tenant table. The constraint is `(org_id, …columns) → (org_id, id)`, so Postgres rejects a reference to another org's row.
- `globalForeignKey({ columns, foreignTable })` references a global table. It doesn't include `org_id`.
- `tenantIndex(t, name).on(…)` and `tenantUniqueIndex(t, name).on(…)` add `org_id` as the first index column.

Each foreign-key helper refuses the other kind of table.

```ts
import { text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  globalForeignKey,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
} from '../conventions.ts';

export const note = tenantTable(
  'note',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    authorId: dataClass('directory', uuid('author_id').notNull()),
    body: dataClass('sensitive', text('body').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    globalForeignKey({ columns: [t.authorId], foreignTable: person }),
    tenantIndex(t, 'note_org_person_idx').on(t.orgPersonId),
  ],
);
```

## What `checkSchema()` enforces

[`src/schema.test.ts`](src/schema.test.ts) runs `checkSchema()` on every export of the schema. It reports:

- A table not declared with `tenantTable()` or `globalTable()`.
- A column whose data class is missing or isn't one of the three.
- A table without exactly one primary key.
- On a tenant table: a primary key, index, or unique constraint that doesn't begin with `org_id`.
- A foreign key to a tenant table that isn't composite on `org_id`, or one from a global table.
- A global table with an `org_id` column.

`dataClassOf(column)` and `tableKind(table)` read the declarations back, for code that needs a column's class. `sensitiveColumns(schema)` lists every `sensitive` column as `{ table, key, name }` (the TypeScript property and the SQL name) for the redacting logger in [`@tactus/observability`](../observability). It fails closed: a column without a valid class is listed too.
