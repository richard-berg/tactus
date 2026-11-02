// SQL builders for the structure tables (#31), for the audience compiler (#38) and app code. Built
// only with the `sql` template; every value is a bound parameter.
import { Temporal } from '@tactus/clock';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { season, section } from '../schema/structure.ts';
import { encodePlainDate } from '../temporal.ts';

/**
 * A parenthesized subquery (a recursive CTE) returning `id` for the section and every section under
 * it, retired ones included, in the current tenant. `sectionId` may be a bound ID or an SQL
 * expression, such as an outer query's column: `sql\`${t.sectionId} in ${sectionSubtree(id)}\``.
 * The audience compiler passes `orgId` to filter both the root and recursive term explicitly;
 * omitting it preserves the original RLS-only behavior.
 */
export function sectionSubtree(
  sectionId: string | SQLWrapper,
  orgId?: SQLWrapper,
): SQL {
  const root =
    typeof sectionId === 'string' ? sql`${sectionId}::uuid` : sectionId;
  return sql`(with recursive subtree (org_id, id) as (
    select s.org_id, s.id from ${section} s where s.id = ${root}
      ${orgId ? sql`and s.org_id = ${orgId}` : sql``}
    union
    select c.org_id, c.id from ${section} c
      join subtree p on c.org_id = p.org_id and c.parent_section_id = p.id
      ${orgId ? sql`where c.org_id = ${orgId}` : sql``}
  ) select subtree.id from subtree)`;
}

/**
 * A parenthesized subquery returning the season (`id`, `starts_on`, `ends_on`) whose inclusive dates
 * contain `date`, or no row, in the current tenant. Seasons don't overlap (invariant 13), so there's
 * at most one. `date` may be a `Temporal.PlainDate` or an SQL `date` expression.
 */
export function seasonContaining(date: Temporal.PlainDate | SQLWrapper): SQL {
  const day =
    date instanceof Temporal.PlainDate
      ? sql`${encodePlainDate(date)}::date`
      : date;
  return sql`(select s.id, s.starts_on, s.ends_on from ${season} s
    where daterange(s.starts_on, s.ends_on, '[]') @> ${day})`;
}
