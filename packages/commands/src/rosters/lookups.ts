// Read lookups for one person (#33), for the API and #119. They run the @tactus/db builders, so
// there's no second implementation of either rule.
import type { Temporal } from '@tactus/clock';
import {
  effectiveRosterStatuses,
  effectiveSections,
  type DbExecutor,
} from '@tactus/db';
import type { RosterCategory } from '@tactus/domain';
import { sql } from 'drizzle-orm';

export interface EffectiveRosterStatus {
  category: RosterCategory;
  /** The entry's state; `null` when only an override applies. */
  rosterStateDefId: string | null;
  source: 'override' | 'entry';
}

/**
 * The person's effective roster status for the event (`effectiveRosterStatuses()`), or `null` for a
 * standalone event or a person with neither an override nor an entry. `at` defaults to the event's
 * `starts_at` (decision 3).
 */
export async function getEffectiveRosterStatus(
  tx: DbExecutor,
  args: { orgPersonId: string; eventId: string; at?: Temporal.Instant },
): Promise<EffectiveRosterStatus | null> {
  const statuses = effectiveRosterStatuses({
    orgPersonId: args.orgPersonId,
    eventId: args.eventId,
    ...(args.at === undefined ? {} : { at: args.at }),
  });
  const { rows } = await tx.execute<{
    category: RosterCategory;
    roster_state_def_id: string | null;
    source: 'override' | 'entry';
  }>(
    sql`select s.category, s.roster_state_def_id, s.source from ${statuses} s`,
  );
  const [row] = rows;
  return row
    ? {
        category: row.category,
        rosterStateDefId: row.roster_state_def_id,
        source: row.source,
      }
    : null;
}

export interface EffectiveSection {
  sectionId: string;
  source: 'override' | 'anchor' | 'span';
}

/** The person's effective section in the production (`effectiveSections()`), or `null`. */
export async function getEffectiveSection(
  tx: DbExecutor,
  args: { orgPersonId: string; productionId: string },
): Promise<EffectiveSection | null> {
  const sections = effectiveSections(args);
  const { rows } = await tx.execute<{
    section_id: string;
    source: 'override' | 'anchor' | 'span';
  }>(sql`select s.section_id, s.source from ${sections} s`);
  const [row] = rows;
  return row ? { sectionId: row.section_id, source: row.source } : null;
}
