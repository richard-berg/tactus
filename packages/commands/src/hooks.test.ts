import { ORG_A, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { dbTest } from '@tactus/test-db';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { defineCommand, type CommandDefinition } from './define.ts';
import { TimeTravelActiveError } from './errors.ts';
import { extensions } from './internal.ts';
import { commands } from './registry.ts';
import { runCommand } from './run.ts';
import {
  context,
  CountingClock,
  poolDouble,
  seeded,
} from './testing/fixtures.ts';

const allow = () => Promise.resolve();
const synthetic: CommandDefinition[] = [
  defineCommand({
    type: 'synthetic.org_thing',
    scope: 'org',
    input: z.object({ id: z.uuid() }),
    authorize: allow,
    handler: () => Promise.resolve(null),
  }),
  defineCommand({
    type: 'synthetic.platform_thing',
    scope: 'platform',
    input: z.object({ id: z.uuid() }),
    authorize: allow,
    handler: () => Promise.resolve(null),
  }),
];

describe('invariant 16: every command fails while a time-travel instant is set', () => {
  for (const command of [...commands, ...synthetic]) {
    test(`${command.type} refuses before parsing, connecting, or reading the clock`, async () => {
      const pool = poolDouble();
      const clock = new CountingClock();
      const orgId = command.scope === 'org' ? ORG_A : null;
      await expect(
        runCommand(
          pool,
          context({ clock, orgId, timeTravel: { instant: SYNTHETIC_NOW } }),
          command,
          {},
        ),
      ).rejects.toBeInstanceOf(TimeTravelActiveError);
      expect(pool.connects).toBe(0);
      expect(clock.reads).toBe(0);
    });
  }
});

describe('extension points (#114)', () => {
  const noop = defineCommand({
    type: 'synthetic.extended',
    scope: 'org',
    input: z.object({}),
    authorize: () => Promise.reject(new Error('authorize ran')),
    handler: (tx) => (tx as unknown as { probe(): Promise<string> }).probe(),
  });
  const ctx = context({ orgId: ORG_A });

  test('a pre-connect check can refuse before connecting', async () => {
    const pool = poolDouble();
    const refusal = new Error('refused by a pre-connect check');
    extensions.preConnectChecks.push(() => {
      throw refusal;
    });
    try {
      await expect(runCommand(pool, ctx, noop, {})).rejects.toBe(refusal);
      expect(pool.connects).toBe(0);
    } finally {
      extensions.preConnectChecks.pop();
    }
  });

  dbTest(
    'an authorize override skips authorize, and tx operations run on the command client',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const overrides: string[] = [];
      const previous = extensions.authorizeOverride;
      extensions.authorizeOverride = (command) => {
        overrides.push(command.type);
        return true;
      };
      extensions.txOperations.push(
        (_tx, client) =>
          ({
            probe: async () => {
              const { rows } = await client.query<{ org: string }>(
                `select current_setting('tactus.org_id') as org`,
              );
              return rows[0]?.org ?? '';
            },
          }) as never,
      );
      try {
        expect(await runCommand(pool, ctx, noop, {})).toBe(ctx.orgId);
        expect(overrides).toEqual(['synthetic.extended']);
      } finally {
        extensions.authorizeOverride = previous;
        extensions.txOperations.pop();
      }
    },
  );
});
