---
name: tactus-table
description: Checklist for adding or changing a database table or column in packages/db (tenantTable, dataClass, composite foreign keys, CHECK lists, migrations, RLS/audit recipe, time-ranged facts). Use whenever a spec adds a table, column, index, or constraint.
---

# Adding or changing a table

Reference: `packages/db/README.md`, sections "Declaring tables", "Adding a table", and "Time-ranged facts". Canonical example: `policyBinding` in `packages/db/src/schema/people.ts` with migrations `0056`–`0058`.

## Checklist

1. **Value lists first.** If a column holds an enum, add the list to `@tactus/domain` as `export const THINGS = ['a', 'b'] as const;` with `export type Thing = (typeof THINGS)[number];`, next to its area's code.
2. **Declare the table** in `packages/db/src/schema/<area>.ts` with `tenantTable(name, columns, extra)` (org-scoped: almost always) or `globalTable()` (only for things outside any org). Export it from `src/schema/index.ts`.
   - Don't declare `org_id` or `id`; the helper adds them.
   - Wrap **every** column: `dataClass('directory' | 'personal' | 'sensitive', text('x').notNull())`. Use the established classification from the spec or ADR-017. Escalate any unsettled data exposure decision.
   - Times: use the Temporal column builders from the README ("Dates and times"), never Drizzle's `timestamp()`/`date()`.
   - References to tenant tables: `tenantForeignKey(t, { columns: [t.fooId], foreignTable: foo })` in `extra`. Never a plain `.references()`.
   - Indexes and uniques: `tenantIndex(t, name).on(…)`, `tenantUniqueIndex(t, name).on(…)`, or `tenantUnique(t, name).on(…)` (when it's the target of a composite FK).
   - Enum CHECKs are **literals** that mirror the domain list, with a comment saying which list: `check('thing_kind_check', sql\`${t.kind} in ('a', 'b')\`)`. Add a test in `packages/test-db/src/<area>.test.ts` that compares the constraint with the domain list (copy the existing pattern in that file).
3. **Generate the migration:** `pnpm --filter @tactus/db db:generate`. Never hand-write the main migration, and never edit a migration that is already on `origin/main` (CI fails).
4. **RLS and audit recipe**, for every new table:
   `pnpm --filter @tactus/db db:generate --custom --name <table>_rls_audit` (tenant) or `--name <table>_audit` (global). Fill it with exactly this, replacing `<table>`:
   ```sql
   CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.<table>
     FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
   --> statement-breakpoint
   CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.<table>
     FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
   --> statement-breakpoint
   ALTER TABLE public.<table> FORCE ROW LEVEL SECURITY;
   ```
   Drop the last statement for a global table.
5. **Time-ranged fact?** (has `valid_during`): add the fact recipe from the README's "Time-ranged facts" to the same custom migration, and call `describeNoOverlap()` in the area's test-db test.
6. **Backfill?** Read README "Backfills" fully first: set the tenant per org and clear it at the end; never set `tactus.now`.
7. **Fixtures:** if later tasks need rows, add a `seed<Area>()` helper in `packages/test-db/src/fixtures/product/<area>.ts`, export it from the fixtures index, and document it in `packages/test-db/README.md`.
8. **Docs:** add the table under its area in `packages/db/README.md`, and add a "Built (date, #issue)" note in the matching section of `docs/domain-model.md`.
9. `pnpm verify`. The schema test (`checkSchema`), `checkRlsCoverage`, and `checkAuditCoverage` run automatically and tell you what's missing.

## Migration safety

- Never edit a landed migration or snapshot. To fix one, add a new migration.
- Regenerate snapshots with Drizzle. Inspect only relevant sections of the generated JSON.
- Never add a permissive RLS policy, disable FORCE, or grant extra privileges.
- When integrating a newer base conflicts with generated migrations, preserve landed history and regenerate only your unpublished migrations with `db:generate`.
