// `season.create` and `season.update` (#31). Seasons are named ranges of local dates, inclusive at
// both ends, that don't overlap within an org (invariant 13).
import { Temporal } from '@tactus/clock';
import { encodePlainDate, schema, uuidv7 } from '@tactus/db';
import {
  CreateSeasonInput,
  SEASON_FIELDS,
  UpdateSeasonInput,
  type SeasonField,
} from '@tactus/domain';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { postgresError } from '../pg-error.ts';
import { rejectTakenName } from './shared.ts';

const { season } = schema;

const EXCLUSION_VIOLATION = '23P01';
const seasonOverlap = () =>
  new CommandRejected('season_overlap', { status: 409 });

/**
 * Throws `invalid_range` (422) if `endsOn` is before `startsOn`, and `season_overlap` if another of
 * the org's seasons shares a day with them.
 */
async function checkDates(
  tx: CommandTx,
  orgId: string,
  dates: { startsOn: Temporal.PlainDate; endsOn: Temporal.PlainDate },
  except?: string,
): Promise<void> {
  if (Temporal.PlainDate.compare(dates.endsOn, dates.startsOn) < 0) {
    throw new CommandRejected('invalid_range', { status: 422 });
  }
  const [other] = await tx
    .select({ id: season.id })
    .from(season)
    .where(
      and(
        eq(season.orgId, orgId),
        except === undefined ? undefined : ne(season.id, except),
        sql`daterange(${season.startsOn}, ${season.endsOn}, '[]')
          && daterange(${encodePlainDate(dates.startsOn)}::date, ${encodePlainDate(dates.endsOn)}::date, '[]')`,
      ),
    )
    .limit(1);
  if (other) throw seasonOverlap();
}

/** Runs `write`; the exclusion constraint is the backstop for a concurrent overlapping season. */
async function writeSeason(write: () => Promise<unknown>): Promise<void> {
  try {
    await rejectTakenName('season_name_idx', write);
  } catch (error) {
    const pg = postgresError(error);
    if (
      pg?.code === EXCLUSION_VIOLATION &&
      pg.constraint === 'season_no_overlap'
    ) {
      throw seasonOverlap();
    }
    throw error;
  }
}

/**
 * Inserts a season and emits `season.defined`. `endsOn` before `startsOn` is `invalid_range` (422);
 * a season sharing any day with another is `season_overlap`; a taken name is `name_taken`.
 */
export async function createSeason(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateSeasonInput,
): Promise<{ seasonId: string }> {
  const orgId = tenantOf(ctx);
  const startsOn = Temporal.PlainDate.from(input.startsOn);
  const endsOn = Temporal.PlainDate.from(input.endsOn);
  await checkDates(tx, orgId, { startsOn, endsOn });
  const seasonId = uuidv7(ctx.clock);
  await writeSeason(() =>
    tx
      .insert(season)
      .values({ orgId, id: seasonId, name: input.name, startsOn, endsOn }),
  );
  await tx.emit({
    type: 'season.defined',
    seasonId,
    name: input.name,
    startsOn: startsOn.toString(),
    endsOn: endsOn.toString(),
  });
  return { seasonId };
}

export const createSeasonCommand = defineCommand({
  type: 'season.create',
  scope: 'org',
  input: CreateSeasonInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createSeason,
});

/**
 * Renames a season or moves its dates, only in the given fields that differ, and emits
 * `season.changed` with their column names. The resulting dates are checked as for `season.create`.
 * If nothing differs it writes and emits nothing. An ID the tenant can't see is `CommandNotFound`.
 */
export async function updateSeason(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateSeasonInput,
): Promise<{ changed: SeasonField[] }> {
  const orgId = tenantOf(ctx);
  if (input.startsOn !== undefined || input.endsOn !== undefined) {
    // Lock in a separate statement so the read sees the previous date edit's commit.
    // A row lock would assign a transaction ID even on a no-op (invariant 41).
    const key = `tactus.season.dates:${orgId.toLowerCase()}:${input.seasonId.toLowerCase()}`;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`,
    );
  }
  const where = and(eq(season.orgId, orgId), eq(season.id, input.seasonId));
  const [current] = await tx.select().from(season).where(where);
  if (!current) throw new CommandNotFound();
  const startsOn =
    input.startsOn === undefined
      ? current.startsOn
      : Temporal.PlainDate.from(input.startsOn);
  const endsOn =
    input.endsOn === undefined
      ? current.endsOn
      : Temporal.PlainDate.from(input.endsOn);
  const names = new Set<SeasonField>();
  if (input.name !== undefined && input.name !== current.name) {
    names.add('name');
  }
  if (!startsOn.equals(current.startsOn)) names.add('starts_on');
  if (!endsOn.equals(current.endsOn)) names.add('ends_on');
  const changed = SEASON_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  if (names.has('starts_on') || names.has('ends_on')) {
    await checkDates(tx, orgId, { startsOn, endsOn }, current.id);
  }
  await writeSeason(() =>
    tx
      .update(season)
      .set({
        ...(names.has('name') ? { name: input.name } : {}),
        ...(names.has('starts_on') ? { startsOn } : {}),
        ...(names.has('ends_on') ? { endsOn } : {}),
      })
      .where(where),
  );
  await tx.emit({
    type: 'season.changed',
    seasonId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updateSeasonCommand = defineCommand({
  type: 'season.update',
  scope: 'org',
  input: UpdateSeasonInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateSeason,
});
