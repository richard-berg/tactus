// Query builders accept either a bound value or an expression from an outer query.
import type { Temporal } from '@tactus/clock';
import { is, SQL, sql } from 'drizzle-orm';
import { encodeInstant } from './temporal.ts';

export type Ref = string | SQL;
export type At = Temporal.Instant | SQL;

export const uuidOf = (value: Ref): SQL =>
  is(value, SQL) ? value : sql`${value}::uuid`;

export const instantOf = (at: At): SQL =>
  is(at, SQL) ? at : sql`${encodeInstant(at)}::timestamptz`;

export const filterId = (column: SQL, value: Ref | undefined): SQL =>
  value === undefined ? sql`` : sql`and ${column} = ${uuidOf(value)}`;
