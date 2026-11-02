// SQL builders for auditions (#36): each audition's current stage and category, for #38's
// `AuditionStage(stage category, season?)`, #65's pipeline view, and #120. Built only with the `sql`
// template; every value is a bound parameter. It never selects `audition_notes` (`sensitive`).
import { is, SQL, sql } from 'drizzle-orm';
import { audition, auditionStageDef } from '../schema/auditions.ts';

const ref = (value: string | SQL): SQL =>
  is(value, SQL) ? value : sql`${value}::uuid`;

const filter = (column: SQL, value: string | SQL | undefined): SQL =>
  value === undefined ? sql`` : sql`and ${column} = ${ref(value)}`;

/**
 * A parenthesized subquery of `(audition_id, org_person_id, ensemble_id, season_id,
 * audition_stage_def_id, category)`: each audition's current stage. `seasonId` and `ensembleId` may
 * be bound IDs or column expressions (join `LATERAL` for an outer column).
 */
export function auditionStages(
  opts: {
    seasonId?: string | SQL;
    ensembleId?: string | SQL;
    orgId?: string | SQL;
  } = {},
): SQL {
  return sql`(select aus_audition.id as audition_id, aus_audition.org_person_id,
      aus_audition.ensemble_id, aus_audition.season_id, aus_audition.audition_stage_def_id,
      aus_stage.category
    from ${audition} aus_audition
    join ${auditionStageDef} aus_stage
      on aus_stage.org_id = aus_audition.org_id and aus_stage.id = aus_audition.audition_stage_def_id
    where true ${filter(sql`aus_audition.org_id`, opts.orgId)}
      ${filter(sql`aus_stage.org_id`, opts.orgId)} ${filter(sql`aus_audition.season_id`, opts.seasonId)} ${filter(sql`aus_audition.ensemble_id`, opts.ensembleId)})`;
}
