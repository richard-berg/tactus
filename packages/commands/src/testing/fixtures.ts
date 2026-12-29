// Test-only fixtures for @tactus/commands: synthetic events and helpers. Never built or exported.
import {
  FixedClock,
  timeContext,
  type Clock,
  type Temporal,
} from '@tactus/clock';
import {
  defineEvent,
  directoryText,
  eventSchemaOf,
  type EventOf,
} from '@tactus/domain';
import type { FreshDb } from '@tactus/test-db';
import {
  createSyntheticTables,
  seedSyntheticRows,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
  syntheticRows,
} from '@tactus/test-db/fixtures';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { CommandContext } from '../context.ts';

export const parentAdded = defineEvent('synthetic.parent_added', {
  parentId: z.uuid(),
  label: directoryText(),
});
export const personAdded = defineEvent('synthetic.person_added', {
  personId: z.uuid(),
});
const definitions = [parentAdded, personAdded] as const;
export type SyntheticEvent = EventOf<(typeof definitions)[number]>;
export const events = { events: eventSchemaOf(definitions) };

export const PERSON_1 = syntheticRows.people[0]?.id ?? '';
export const NEW_PARENT = '01920000-0000-7000-8000-0000000001f1';
export const NEW_PARENT_2 = '01920000-0000-7000-8000-0000000001f2';
export const NEW_PERSON = '01920000-0000-7000-8000-0000000000a7';

/** A clock that counts its reads. */
export class CountingClock implements Clock {
  reads = 0;
  readonly #inner: FixedClock;
  constructor(at: Temporal.Instant = SYNTHETIC_NOW) {
    this.#inner = new FixedClock(at);
  }
  now(): Temporal.Instant {
    this.reads += 1;
    return this.#inner.now();
  }
}

/** A pool that records `connect()` calls and fails them. */
export function poolDouble(): Pool & { connects: number } {
  const double = {
    connects: 0,
    connect() {
      double.connects += 1;
      return Promise.reject(new Error('the pool double never connects'));
    },
  };
  return double as unknown as Pool & { connects: number };
}

export function context(
  overrides: Partial<CommandContext> = {},
): CommandContext {
  const wall =
    overrides.wallClock ??
    (overrides.timeTravel ? undefined : overrides.clock) ??
    new FixedClock(SYNTHETIC_NOW);
  return {
    ...timeContext(wall, overrides.timeTravel ?? null),
    requestId: SYNTHETIC_REQUEST_ID,
    actor: { kind: 'person', id: SYNTHETIC_ACTOR },
    orgId: null,
    source: 'admin',
    ...overrides,
  };
}

/** A fresh database with the synthetic tables and rows, and an app-role pool on it. */
export async function seeded(freshDb: FreshDb, poolSize = 10) {
  const migrator = await freshDb.migrator();
  await createSyntheticTables(migrator);
  await seedSyntheticRows(migrator);
  return { migrator, pool: freshDb.appPool({ max: poolSize }) };
}
