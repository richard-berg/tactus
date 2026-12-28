// Custom-field commands, validateCustomValues(), and custom values on org_person.create and
// org_person.update (#116), run through runCommand() as tactus_app after seedCustomFields().
import { FixedClock } from '@tactus/clock';
import { schema, setSessionContext, type Actor } from '@tactus/db';
import { CUSTOM_FIELD_TYPES, type CustomFieldType } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_CUSTOM_FIELDS,
  ORG_A_CUSTOM_VALUES,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_PEOPLE,
  PERSON_LINKED,
  RETIRED_FLAG_RETIRED_AT,
  seedCustomFields,
  SYNTHETIC_CUSTOM_FIELDS,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { CommandContext } from '../context.ts';
import { defineCommand, type CommandDefinition } from '../define.ts';
import {
  CommandForbidden,
  CommandInputError,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import {
  createOrgPersonCommand,
  updateOrgPersonCommand,
} from '../people/index.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  CUSTOM_VALUE_REJECTIONS,
  customFieldCommands,
  defineCustomFieldCommand,
  retireCustomFieldCommand,
  updateCustomFieldCommand,
  type UpdateCustomFieldInput,
  validateCustomValues,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const F = ORG_A_CUSTOM_FIELDS;
const [A_LIN, A_ALTO, A_TENOR] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
];
const B_SOPRANO = ORG_B_PEOPLE[1]?.id ?? '';

const inOrg = (orgId: string = ORG_A, actor: Actor = OPERATOR) =>
  context({ orgId, actor });
const asSystem = (purpose: string, orgId: string = ORG_A) =>
  context({ orgId, actor: systemActor(purpose), source: 'system' });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedCustomFields(migrator);
  return { migrator, pool: freshDb.appPool() };
}

const run = (
  pool: Pool,
  command: unknown,
  input: unknown,
  ctx: CommandContext = inOrg(),
) => runCommand(pool, ctx, command as CommandDefinition, input);

/** Rows of `sql` as the migrator, with `orgId` as the tenant. */
const rowsOf = <T>(
  migrator: Client,
  sql: string,
  params: unknown[] = [],
  orgId: string = ORG_A,
) =>
  asTenant(migrator, orgId, async () => {
    const { rows } = await migrator.query(sql, params);
    return rows as T[];
  });

const eventsOf = (migrator: Client, orgId: string = ORG_A) =>
  rowsOf<{ type: string; payload: Record<string, unknown> }>(
    migrator,
    'select type, payload from domain_event order by xact_id, seq',
    [],
    orgId,
  ).then((rows) => rows.map((r) => [r.type, r.payload]));

const definitions = (migrator: Client, orgId: string = ORG_A) =>
  asTenant(migrator, orgId, () =>
    drizzle({ client: migrator, schema })
      .select()
      .from(schema.customFieldDef)
      .orderBy(schema.customFieldDef.sortOrder),
  );

const definition = async (migrator: Client, id: string, orgId = ORG_A) =>
  (await definitions(migrator, orgId)).find((d) => d.id === id);

const customOf = async (migrator: Client, id: string, orgId = ORG_A) =>
  (
    await rowsOf<{ custom: Record<string, unknown> }>(
      migrator,
      'select custom from org_person where id = $1',
      [id],
      orgId,
    )
  )[0]?.custom;

const STATE_TABLES = [
  'custom_field_def',
  'org_person',
  'domain_event',
  'audit_log',
] as const;

/** Row counts of org A's custom-field definitions, people, events, and audit rows, and its values. */
const snapshot = (migrator: Client) =>
  rowsOf<{ state: unknown }>(
    migrator,
    `select json_build_object(${STATE_TABLES.map(
      (t) => `'${t}', (select count(*) from ${t})`,
    ).join(
      ', ',
    )}, 'custom', (select json_agg(custom order by id) from org_person)) as state`,
  ).then((rows) => rows[0]?.state);

const rejection = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CommandRejected);
  return error as CommandRejected;
};

/** Runs `validateCustomValues()` for `org_person` in a read-only org command. */
const validateCommand = defineCommand({
  type: 'synthetic.validate_custom',
  scope: 'org',
  input: z.object({
    patch: z.record(z.string(), z.unknown()),
    current: z.record(z.string(), z.unknown()).optional(),
  }),
  authorize: () => Promise.resolve(),
  handler: (tx, _ctx, input) =>
    validateCustomValues(tx, 'org_person', input.patch, input.current),
});

const validate = (
  pool: Pool,
  patch: Record<string, unknown>,
  current?: Record<string, unknown>,
  orgId: string = ORG_A,
) => run(pool, validateCommand, { patch, current }, inOrg(orgId));

/** Adds `height` (number), `parts` (multi_select; `c` retired), and `active` (boolean) to org A. */
async function defineMoreTypes(pool: Pool) {
  for (const input of [
    { key: 'height', label: 'Height', type: 'number' },
    {
      key: 'parts',
      label: 'Parts',
      type: 'multi_select',
      options: ['a', 'b', 'c'].map((value) => ({ value, label: value })),
    },
    { key: 'active', label: 'Active', type: 'boolean' },
  ]) {
    const { fieldId } = (await run(pool, defineCustomFieldCommand, {
      entity: 'org_person',
      dataClass: 'directory',
      visibility: 'members',
      memberEditable: false,
      ...input,
    })) as { fieldId: string };
    if (input.key === 'parts') {
      await run(pool, updateCustomFieldCommand, {
        fieldId,
        retireOptions: ['c'],
      });
    }
  }
}

const field = (type: CustomFieldType) => ({
  entity: 'org_person',
  key: `f_${type}`,
  label: `Field ${type}`,
  type,
  dataClass: 'personal',
  visibility: 'admins',
  memberEditable: true,
  ...(type === 'select' || type === 'multi_select'
    ? {
        options: [
          { value: 'one', label: 'One' },
          { value: 'two', label: 'Two' },
        ],
      }
    : {}),
});

describe('the registry', () => {
  test('lists the custom-field commands, with their system purposes', () => {
    expect(commands).toEqual(expect.arrayContaining([...customFieldCommands]));
    expect(customFieldCommands.map((c) => [c.type, c.system])).toEqual([
      ['custom_field.define', ['seed.synthetic', 'import.commit']],
      ['custom_field.update', []],
      ['custom_field.retire', []],
    ]);
    expect(createOrgPersonCommand.system).toEqual([
      'seed.synthetic',
      'import.commit',
    ]);
    expect(updateOrgPersonCommand.system).toEqual([
      'seed.synthetic',
      'import.commit',
    ]);
  });
});

describe('custom_field.define and custom_field.update', () => {
  dbTest(
    'round-trip every type, and its values through org_person',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const ids: Record<string, string> = {};
      for (const type of CUSTOM_FIELD_TYPES) {
        const { fieldId } = (await run(
          pool,
          defineCustomFieldCommand,
          field(type),
          inOrg(ORG_B),
        )) as { fieldId: string };
        ids[type] = fieldId;
      }
      const defs = await definitions(migrator, ORG_B);
      expect(defs).toEqual(
        CUSTOM_FIELD_TYPES.map((type, i) => {
          const { options = null, ...rest } = field(type) as Record<
            string,
            unknown
          >;
          return {
            orgId: ORG_B,
            id: ids[type],
            ...rest,
            options,
            // ORG_B had no fields, so the default order starts at 1.
            sortOrder: i + 1,
            retiredAt: null,
          };
        }),
      );
      expect(await eventsOf(migrator, ORG_B)).toEqual(
        CUSTOM_FIELD_TYPES.map((type) => [
          'custom_field.defined',
          { fieldId: ids[type], entity: 'org_person' },
        ]),
      );

      const values = {
        f_text: 'Synthetic text',
        f_number: 1.5,
        f_date: '2026-02-03',
        f_select: 'two',
        f_multi_select: ['two', 'one'],
        f_boolean: false,
        f_person_ref: B_SOPRANO,
      };
      const { orgPersonId } = (await run(
        pool,
        createOrgPersonCommand,
        { givenName: 'Ada', custom: values },
        inOrg(ORG_B),
      )) as { orgPersonId: string };
      expect(await customOf(migrator, orgPersonId, ORG_B)).toEqual({
        ...values,
        f_multi_select: ['one', 'two'],
      });

      for (const type of CUSTOM_FIELD_TYPES) {
        expect(
          await run(
            pool,
            updateCustomFieldCommand,
            {
              fieldId: ids[type],
              label: `Renamed ${type}`,
              visibility: 'members',
              memberEditable: false,
              sortOrder: 20,
            },
            inOrg(ORG_B),
          ),
        ).toEqual({
          changed: ['label', 'visibility', 'member_editable', 'sort_order'],
        });
      }
      const byId = (a: { id: string }, b: { id: string }) =>
        a.id < b.id ? -1 : 1;
      expect((await definitions(migrator, ORG_B)).sort(byId)).toEqual(
        [...defs].sort(byId).map((d) => ({
          ...d,
          label: `Renamed ${d.type}`,
          visibility: 'members',
          memberEditable: false,
          sortOrder: 20,
        })),
      );
    },
  );

  dbTest(
    'define: defaults to one past the last sort order, and accepts the system purposes',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const base = { ...field('text'), dataClass: 'directory' };
      const { fieldId } = (await run(pool, defineCustomFieldCommand, base)) as {
        fieldId: string;
      };
      expect((await definition(migrator, fieldId))?.sortOrder).toBe(
        SYNTHETIC_CUSTOM_FIELDS.length + 1,
      );
      for (const [n, purpose] of [
        'seed.synthetic',
        'import.commit',
      ].entries()) {
        const { fieldId: id } = (await run(
          pool,
          defineCustomFieldCommand,
          { ...base, key: `f_sys_${String(n)}`, sortOrder: 50 + n },
          asSystem(purpose),
        )) as { fieldId: string };
        expect((await definition(migrator, id))?.sortOrder).toBe(50 + n);
      }
      // The same key on another entity, or in another org, is free.
      await run(pool, defineCustomFieldCommand, {
        ...base,
        key: 'voice_range',
        entity: 'event',
      });
      await run(
        pool,
        defineCustomFieldCommand,
        { ...base, key: 'voice_range' },
        inOrg(ORG_B),
      );
    },
  );

  dbTest(
    'the operator can manage fields, a person without roles cannot and only define allows system actors',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const inputs: [CommandDefinition, unknown, boolean][] = [
        [defineCustomFieldCommand, field('text'), true],
        [
          updateCustomFieldCommand,
          { fieldId: F.voiceRange, label: 'Range' },
          false,
        ],
        [retireCustomFieldCommand, { fieldId: F.voiceRange }, false],
      ];
      for (const [command, input, system] of inputs) {
        const refused = [
          inOrg(ORG_A, NON_OPERATOR),
          inOrg(ORG_A, ANONYMOUS),
          asSystem('job.synthetic'),
          ...(system
            ? []
            : [asSystem('seed.synthetic'), asSystem('import.commit')]),
        ];
        for (const ctx of refused) {
          await expect(run(pool, command, input, ctx)).rejects.toBeInstanceOf(
            CommandForbidden,
          );
        }
      }
    },
  );

  dbTest(
    'rejections write nothing, and carry no input value',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      const secret = canary('label');
      const cases: [string, CommandDefinition, unknown, string, number][] = [
        [
          'a taken key',
          defineCustomFieldCommand,
          { ...field('text'), key: 'voice_range', label: secret },
          'key_taken',
          409,
        ],
        [
          'a taken key on a retired field',
          defineCustomFieldCommand,
          { ...field('text'), key: 'retired_flag' },
          'key_taken',
          409,
        ],
        [
          'a members-visible sensitive field',
          defineCustomFieldCommand,
          {
            ...field('text'),
            dataClass: 'sensitive',
            visibility: 'members',
            memberEditable: false,
          },
          'sensitive_admins_only',
          422,
        ],
        [
          'a member-editable sensitive field',
          defineCustomFieldCommand,
          { ...field('text'), dataClass: 'sensitive', memberEditable: true },
          'sensitive_admins_only',
          422,
        ],
        [
          'options on a text field',
          defineCustomFieldCommand,
          { ...field('text'), options: [{ value: 'a', label: 'A' }] },
          'options_not_allowed',
          422,
        ],
        [
          'making a sensitive field members-visible',
          updateCustomFieldCommand,
          { fieldId: F.emergencyContact, visibility: 'members' },
          'sensitive_admins_only',
          422,
        ],
        [
          'making a sensitive field member-editable',
          updateCustomFieldCommand,
          { fieldId: F.emergencyContact, memberEditable: true },
          'sensitive_admins_only',
          422,
        ],
        [
          'adding an option that exists, retired',
          updateCustomFieldCommand,
          { fieldId: F.voiceRange, addOptions: [{ value: 'mid', label: 'M' }] },
          'option_taken',
          409,
        ],
        [
          'retiring an option that does not exist',
          updateCustomFieldCommand,
          { fieldId: F.voiceRange, retireOptions: ['alto'] },
          'unknown_option',
          422,
        ],
        [
          'options on a date field',
          updateCustomFieldCommand,
          { fieldId: F.joinedOn, retireOptions: ['x'] },
          'options_not_allowed',
          422,
        ],
      ];
      for (const [name, command, input, code, status] of cases) {
        const error = await rejection(run(pool, command, input));
        expect({ code: error.code, status: error.status }, name).toEqual({
          code,
          status,
        });
        expectNoCanaries(error, [secret]);
      }
      const invalid: [CommandDefinition, unknown][] = [
        [defineCustomFieldCommand, { ...field('text'), key: 'Voice-Range' }],
        [defineCustomFieldCommand, { ...field('text'), entity: 'venue' }],
        [defineCustomFieldCommand, { ...field('text'), type: 'file' }],
        [defineCustomFieldCommand, { ...field('text'), dataClass: 'secret' }],
        [defineCustomFieldCommand, { ...field('text'), label: '' }],
        [
          defineCustomFieldCommand,
          {
            ...field('select'),
            options: [
              { value: 'a', label: 'A' },
              { value: 'a', label: 'B' },
            ],
          },
        ],
        [updateCustomFieldCommand, { fieldId: F.voiceRange }],
        [retireCustomFieldCommand, { fieldId: 'not-a-uuid' }],
      ];
      for (const [command, input] of invalid) {
        await expect(run(pool, command, input)).rejects.toBeInstanceOf(
          CommandInputError,
        );
      }
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'update: options are appended and retired, never removed; a no-op writes nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      expect(
        await run(pool, updateCustomFieldCommand, {
          fieldId: F.voiceRange,
          addOptions: [{ value: 'very_high', label: 'Very high' }],
          retireOptions: ['low', 'mid'],
        }),
      ).toEqual({ changed: ['options'] });
      expect((await definition(migrator, F.voiceRange))?.options).toEqual([
        { value: 'high', label: 'High' },
        { value: 'low', label: 'Low', retired: true },
        { value: 'mid', label: 'Middle', retired: true },
        { value: 'very_high', label: 'Very high' },
      ]);
      expect(await eventsOf(migrator)).toEqual([
        [
          'custom_field.updated',
          { fieldId: F.voiceRange, changed: ['options'] },
        ],
      ]);
      // Retiring an option keeps the values that name it (Alto's `low`).
      expect(await customOf(migrator, A_ALTO)).toMatchObject({
        voice_range: 'low',
      });

      const before = await snapshot(migrator);
      const current = await definition(migrator, F.voiceRange);
      expect(
        await run(pool, updateCustomFieldCommand, {
          fieldId: F.voiceRange,
          label: current?.label,
          visibility: current?.visibility,
          memberEditable: current?.memberEditable,
          retireOptions: ['low'],
          sortOrder: current?.sortOrder,
        }),
      ).toEqual({ changed: [] });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    "update: the immutable columns have no input, a field the tenant can't see is not found",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await definition(migrator, F.joinedOn);
      expect(
        await run(pool, updateCustomFieldCommand, {
          fieldId: F.joinedOn,
          label: 'Joined',
          entity: 'event',
          key: 'joined',
          type: 'text',
          dataClass: 'sensitive',
          retiredAt: '2026-01-01T00:00:00Z',
        }),
      ).toEqual({ changed: ['label'] });
      expect(await definition(migrator, F.joinedOn)).toEqual({
        ...before,
        label: 'Joined',
      });
      for (const command of [
        updateCustomFieldCommand,
        retireCustomFieldCommand,
      ]) {
        await expect(
          run(pool, command, { fieldId: F.joinedOn, label: 'X' }, inOrg(ORG_B)),
        ).rejects.toBeInstanceOf(CommandNotFound);
      }
    },
  );
});

describe('concurrent custom_field.update options', () => {
  const high = { value: 'high', label: 'High' };
  const low = { value: 'low', label: 'Low' };
  const mid = { value: 'mid', label: 'Middle', retired: true };
  const veryHigh = { value: 'very_high', label: 'Very high' };
  const veryLow = { value: 'very_low', label: 'Very low' };
  const changed = { changed: ['options'] };
  const event = ['custom_field.updated', { fieldId: F.voiceRange, ...changed }];

  type OptionEdit = Pick<
    UpdateCustomFieldInput,
    'addOptions' | 'retireOptions'
  >;

  async function race(freshDb: FreshDb, first: OptionEdit, second: OptionEdit) {
    const { migrator, pool } = await seeded(freshDb);
    const blocker = await freshDb.app();
    const observer = drizzle({ client: migrator });
    const waiting = async () => {
      const { rows } = await observer.execute(sql`
        select pid from pg_stat_activity
        where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0
      `);
      return rows;
    };

    // Queue both commands in order behind a row lock. With an unlocked read,
    // both have built their replacement arrays by the time both writes block.
    const pending: Promise<unknown>[] = [];
    await blocker.query('begin');
    try {
      await setSessionContext(blocker, {
        orgId: ORG_A,
        actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
        now: SYNTHETIC_NOW,
      });
      await drizzle({ client: blocker }).execute(sql`
        select 1 from ${schema.customFieldDef}
        where org_id = ${ORG_A} and id = ${F.voiceRange} for update
      `);
      for (const edit of [first, second]) {
        const update = runCommand(pool, inOrg(), updateCustomFieldCommand, {
          fieldId: F.voiceRange,
          ...edit,
        });
        pending.push(update.catch((error: unknown) => error));
        await expect
          .poll(waiting, { timeout: 5_000 })
          .toHaveLength(pending.length);
      }
    } finally {
      await blocker.query('rollback');
    }

    const results = await Promise.all(pending);
    const options = (await definition(migrator, F.voiceRange))?.options;
    const events = await eventsOf(migrator);
    return { migrator, results, options, events };
  }

  dbTest('keeps both distinct additions in order', async ({ freshDb }) => {
    const { results, options, events } = await race(
      freshDb,
      { addOptions: [veryHigh] },
      { addOptions: [veryLow] },
    );
    expect(results).toEqual([changed, changed]);
    expect(options).toEqual([high, low, mid, veryHigh, veryLow]);
    expect(events).toEqual([event, event]);
  });

  dbTest(
    'an addition preserves a concurrent retirement and existing values',
    async ({ freshDb }) => {
      const { migrator, results, options, events } = await race(
        freshDb,
        { retireOptions: ['low'] },
        { addOptions: [veryHigh] },
      );
      expect(results).toEqual([changed, changed]);
      expect(options).toEqual([high, { ...low, retired: true }, mid, veryHigh]);
      expect(events).toEqual([event, event]);
      expect(await customOf(migrator, A_ALTO)).toMatchObject({
        voice_range: 'low',
      });
    },
  );

  dbTest(
    'rejects a duplicate addition with option_taken and emits once',
    async ({ freshDb }) => {
      const { results, options, events } = await race(
        freshDb,
        { addOptions: [veryHigh] },
        { addOptions: [{ ...veryHigh, label: 'Other label' }] },
      );
      expect(results[0]).toEqual(changed);
      expect(results[1]).toBeInstanceOf(CommandRejected);
      expect(results[1]).toMatchObject({ code: 'option_taken', status: 409 });
      expect(options).toEqual([high, low, mid, veryHigh]);
      expect(events).toEqual([event]);
    },
  );

  dbTest(
    'a repeated retirement becomes a no-op after waiting',
    async ({ freshDb }) => {
      const { results, options, events } = await race(
        freshDb,
        { retireOptions: ['low'] },
        { retireOptions: ['low'] },
      );
      expect(results).toEqual([changed, { changed: [] }]);
      expect(options).toEqual([high, { ...low, retired: true }, mid]);
      expect(events).toEqual([event]);
    },
  );
});

describe('custom_field.retire', () => {
  dbTest(
    'sets retired_at to the command instant, once; values stay',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      expect(
        await run(pool, retireCustomFieldCommand, { fieldId: F.voiceRange }),
      ).toEqual({ changed: true });
      expect((await definition(migrator, F.voiceRange))?.retiredAt).toEqual(
        SYNTHETIC_NOW,
      );
      expect(await eventsOf(migrator)).toEqual([
        ['custom_field.retired', { fieldId: F.voiceRange }],
      ]);
      expect(await customOf(migrator, A_LIN)).toMatchObject({
        voice_range: 'high',
      });
      const before = await snapshot(migrator);
      expect(
        await run(pool, retireCustomFieldCommand, { fieldId: F.voiceRange }),
      ).toEqual({ changed: false });
      expect(
        await run(pool, retireCustomFieldCommand, { fieldId: F.retiredFlag }),
      ).toEqual({ changed: false });
      expect(await snapshot(migrator)).toEqual(before);
      expect((await definition(migrator, F.retiredFlag))?.retiredAt).toEqual(
        RETIRED_FLAG_RETIRED_AT,
      );
    },
  );

  dbTest(
    'concurrent retirements preserve the first instant with one update and one event',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const field = { fieldId: F.voiceRange };
      const written = Promise.withResolvers<undefined>();
      const holdFirst = defineCommand({
        ...retireCustomFieldCommand,
        async handler(tx, ctx, input) {
          const result = await retireCustomFieldCommand.handler(tx, ctx, input);
          written.resolve(undefined);
          // Keep the first retirement uncommitted until the second is waiting on it.
          const waiters = async () => {
            const { rows } = await tx.execute(sql`
              select 1 from pg_locks
              where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
            `);
            return rows;
          };
          await expect.poll(waiters, { timeout: 5_000 }).toHaveLength(1);
          return result;
        },
      });
      const later = {
        ...inOrg(ORG_A.toUpperCase()),
        clock: new FixedClock(SYNTHETIC_NOW.add({ minutes: 1 })),
      };
      const results = await Promise.all([
        runCommand(pool, inOrg(), holdFirst, field),
        written.promise.then(() =>
          runCommand(pool, later, retireCustomFieldCommand, field),
        ),
      ]);

      const retiredAt = (await definition(migrator, field.fieldId))?.retiredAt;
      const updates = await rowsOf(
        migrator,
        `select row_id, changed_columns from audit_log
         where org_id = $1 and table_name = 'custom_field_def' and op = 'update'`,
        [ORG_A],
      );
      expect({
        results,
        retiredAt: retiredAt?.toString(),
        events: await eventsOf(migrator),
        updates,
      }).toEqual({
        results: [{ changed: true }, { changed: false }],
        retiredAt: SYNTHETIC_NOW.toString(),
        events: [['custom_field.retired', field]],
        updates: [{ row_id: field.fieldId, changed_columns: ['retired_at'] }],
      });
      for (const [id, values] of Object.entries(ORG_A_CUSTOM_VALUES)) {
        expect(await customOf(migrator, id)).toEqual(values);
      }
    },
  );
});

describe('validateCustomValues()', () => {
  dbTest(
    'accepts a valid value of each type, and returns the merged values with keys sorted',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await defineMoreTypes(pool);
      expect(
        await validate(
          pool,
          {
            voice_range: 'high',
            emergency_contact: 'Synthetic Contact',
            buddy: A_TENOR.toUpperCase(),
            joined_on: '2021-01-02',
            height: -2.5,
            parts: ['b', 'a'],
            active: true,
          },
          { retired_flag: true, zzz_orphan: 'kept' },
        ),
      ).toEqual({
        active: true,
        buddy: A_TENOR,
        emergency_contact: 'Synthetic Contact',
        height: -2.5,
        joined_on: '2021-01-02',
        parts: ['a', 'b'],
        retired_flag: true,
        voice_range: 'high',
        zzz_orphan: 'kept',
      });
      const merged = await validate(
        pool,
        { voice_range: 'low' },
        {
          voice_range: 'high',
          buddy: A_TENOR,
        },
      );
      expect(Object.keys(merged as object)).toEqual(['buddy', 'voice_range']);
      // `null` removes a key, and so does an empty multi_select; clearing a retired field is allowed.
      expect(
        await validate(
          pool,
          { voice_range: null, parts: [], retired_flag: null, buddy: null },
          { voice_range: 'high', parts: ['a'], retired_flag: true },
        ),
      ).toEqual({});
      expect(await validate(pool, {}, { b: 1, a: 2 })).toEqual({ a: 2, b: 1 });
    },
  );

  dbTest(
    'rejects each reason with the key, and never the value',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await defineMoreTypes(pool);
      const secret = canary('custom');
      const cases: [Record<string, unknown>, string, string][] = [
        [{ nope: secret }, 'nope', 'unknown_key'],
        [{ 'Not-A-Key': secret }, 'Not-A-Key', 'unknown_key'],
        [{ retired_flag: true }, 'retired_flag', 'retired'],
        [{ emergency_contact: 7 }, 'emergency_contact', 'wrong_type'],
        [
          { emergency_contact: `${secret}${'x'.repeat(2000)}` },
          'emergency_contact',
          'wrong_type',
        ],
        [{ height: secret }, 'height', 'wrong_type'],
        [{ height: Number.POSITIVE_INFINITY }, 'height', 'wrong_type'],
        [{ joined_on: secret }, 'joined_on', 'wrong_type'],
        [{ joined_on: '2021-02-30' }, 'joined_on', 'wrong_type'],
        [{ active: 'true' }, 'active', 'wrong_type'],
        [{ active: [] }, 'active', 'wrong_type'],
        [{ retired_flag: [] }, 'retired_flag', 'retired'],
        [{ voice_range: ['high'] }, 'voice_range', 'wrong_type'],
        [{ parts: ['a', 'a'] }, 'parts', 'wrong_type'],
        [{ parts: 'a' }, 'parts', 'wrong_type'],
        [{ buddy: secret }, 'buddy', 'wrong_type'],
        [{ voice_range: secret }, 'voice_range', 'unknown_option'],
        [{ voice_range: 'mid' }, 'voice_range', 'unknown_option'],
        [{ parts: ['a', 'c'] }, 'parts', 'unknown_option'],
        [{ parts: [secret] }, 'parts', 'unknown_option'],
        [{ buddy: B_SOPRANO }, 'buddy', 'missing_person'],
        [
          { buddy: '01920000-0000-7000-8000-0000000fffff' },
          'buddy',
          'missing_person',
        ],
      ];
      const seen = new Set<string>();
      for (const [patch, key, reason] of cases) {
        const error = await rejection(validate(pool, patch));
        expect(
          {
            code: error.code,
            status: error.status,
            problemDetails: error.problemDetails,
          },
          JSON.stringify(Object.keys(patch)),
        ).toEqual({
          code: 'invalid_custom_field',
          status: 422,
          problemDetails: { key, reason },
        });
        expectNoCanaries(
          {
            message: error.message,
            stack: error.stack,
            details: error.details,
            problemDetails: error.problemDetails,
          },
          [secret],
        );
        seen.add(reason);
      }
      expect([...seen].sort()).toEqual([...CUSTOM_VALUE_REJECTIONS].sort());
      // The first bad key in key order; people are looked up once every shape is valid.
      expect(
        (await rejection(validate(pool, { voice_range: 'mid', buddy: 'x' })))
          .problemDetails,
      ).toEqual({ key: 'buddy', reason: 'wrong_type' });
      expect(
        (
          await rejection(
            validate(pool, { voice_range: 'mid', buddy: B_SOPRANO }),
          )
        ).problemDetails,
      ).toEqual({ key: 'voice_range', reason: 'unknown_option' });
    },
  );

  dbTest(
    "person_ref: an OrgPerson in the tenant's org, never another org's",
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      expect(await validate(pool, { buddy: A_LIN })).toEqual({
        buddy: A_LIN,
      });
      expect(
        (await rejection(validate(pool, { buddy: B_SOPRANO }))).problemDetails,
      ).toEqual({ key: 'buddy', reason: 'missing_person' });
      // ORG_B has no `buddy` field at all.
      expect(
        (await rejection(validate(pool, { buddy: B_SOPRANO }, {}, ORG_B)))
          .problemDetails,
      ).toEqual({ key: 'buddy', reason: 'unknown_key' });
    },
  );
});

describe('org_person.create and org_person.update with custom', () => {
  dbTest(
    'create stores the validated values; the event carries none',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const secret = canary('emergency-contact');
      const { orgPersonId } = (await run(pool, createOrgPersonCommand, {
        givenName: 'Ada',
        custom: {
          voice_range: 'low',
          emergency_contact: secret,
          buddy: A_LIN,
          joined_on: null,
        },
      })) as { orgPersonId: string };
      expect(await customOf(migrator, orgPersonId)).toEqual({
        buddy: A_LIN,
        emergency_contact: secret,
        voice_range: 'low',
      });
      const events = await eventsOf(migrator);
      expect(events).toEqual([['org_person.created', { orgPersonId }]]);
      expectNoCanaries(events, [secret]);
      // Without `custom`, it's `{}`.
      const { orgPersonId: plain } = (await run(pool, createOrgPersonCommand, {
        givenName: 'Bea',
      })) as { orgPersonId: string };
      expect(await customOf(migrator, plain)).toEqual({});
    },
  );

  dbTest(
    'update stores the merged values and names `custom`, never its keys; a no-op writes nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const secret = canary('emergency-contact');
      const before = (await customOf(migrator, A_ALTO)) ?? {};
      expect(before).toEqual(ORG_A_CUSTOM_VALUES[A_ALTO]);
      expect(
        await run(pool, updateOrgPersonCommand, {
          orgPersonId: A_ALTO,
          patch: { bio: 'Synthetic.' },
          custom: {
            emergency_contact: secret,
            voice_range: 'high',
            joined_on: null,
          },
        }),
      ).toEqual({ changed: ['bio', 'custom'] });
      // The retired field's value survives an update that doesn't touch it.
      expect(await customOf(migrator, A_ALTO)).toEqual({
        emergency_contact: secret,
        retired_flag: true,
        voice_range: 'high',
      });
      const [row] = await rowsOf<{ overridden_fields: string[] }>(
        migrator,
        'select overridden_fields from org_person where id = $1',
        [A_ALTO],
      );
      expect(row?.overridden_fields).toEqual(['bio']);

      // A custom-only change marks no override.
      const [tenorBefore] = await rowsOf<{ overridden_fields: string[] }>(
        migrator,
        'select overridden_fields from org_person where id = $1',
        [A_TENOR],
      );
      expect(
        await run(pool, updateOrgPersonCommand, {
          orgPersonId: A_TENOR,
          custom: { voice_range: 'low' },
        }),
      ).toEqual({ changed: ['custom'] });
      const events = await eventsOf(migrator);
      expect(events).toEqual([
        [
          'org_person.updated',
          { orgPersonId: A_ALTO, changed: ['bio', 'custom'] },
        ],
        ['org_person.updated', { orgPersonId: A_TENOR, changed: ['custom'] }],
      ]);
      expectNoCanaries(events, [secret]);
      expect(
        (
          await rowsOf<{ overridden_fields: string[] }>(
            migrator,
            'select overridden_fields from org_person where id = $1',
            [A_TENOR],
          )
        )[0]?.overridden_fields,
      ).toEqual(tenorBefore?.overridden_fields);

      const unchanged = await snapshot(migrator);
      expect(
        await run(pool, updateOrgPersonCommand, {
          orgPersonId: A_ALTO,
          custom: {
            emergency_contact: secret,
            voice_range: 'high',
            joined_on: null,
          },
        }),
      ).toEqual({ changed: [] });
      expect(await snapshot(migrator)).toEqual(unchanged);
    },
  );

  for (const clear of [[], null]) {
    dbTest(
      `${JSON.stringify(clear)} clears a retired multi_select once and preserves unrelated values`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const { fieldId } = await runCommand(
          pool,
          inOrg(),
          defineCustomFieldCommand,
          field('multi_select'),
        );
        const update = (value: string[] | null) =>
          run(pool, updateOrgPersonCommand, {
            orgPersonId: A_ALTO,
            custom: { f_multi_select: value },
          });
        await update(['one']);
        await run(pool, retireCustomFieldCommand, { fieldId });
        expect(await customOf(migrator, A_ALTO)).toEqual({
          ...ORG_A_CUSTOM_VALUES[A_ALTO],
          f_multi_select: ['one'],
        });

        const retired = await snapshot(migrator);
        await expect(update(['two'])).rejects.toMatchObject({
          code: 'invalid_custom_field',
          status: 422,
          problemDetails: { key: 'f_multi_select', reason: 'retired' },
        });
        expect(await snapshot(migrator)).toEqual(retired);

        const events = await eventsOf(migrator);
        expect(await update(clear)).toEqual({ changed: ['custom'] });
        expect(await customOf(migrator, A_ALTO)).toEqual(
          ORG_A_CUSTOM_VALUES[A_ALTO],
        );
        expect(await eventsOf(migrator)).toEqual([
          ...events,
          ['org_person.updated', { orgPersonId: A_ALTO, changed: ['custom'] }],
        ]);

        const cleared = await snapshot(migrator);
        expect(await update(clear)).toEqual({ changed: [] });
        expect(await snapshot(migrator)).toEqual(cleared);
      },
    );
  }

  dbTest(
    'an invalid patch writes nothing, profile fields included',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      const secret = canary('custom');
      const failures = [
        () =>
          run(pool, createOrgPersonCommand, {
            givenName: 'Ada',
            custom: { voice_range: 'high', buddy: B_SOPRANO },
          }),
        () =>
          run(pool, updateOrgPersonCommand, {
            orgPersonId: A_ALTO,
            patch: { bio: 'Synthetic.' },
            custom: { voice_range: secret },
          }),
        () =>
          run(pool, updateOrgPersonCommand, {
            orgPersonId: A_LIN,
            custom: { retired_flag: false },
          }),
      ];
      for (const failure of failures) {
        const error = await rejection(failure());
        expect(error.code).toBe('invalid_custom_field');
        expectNoCanaries(error, [secret]);
      }
      await expect(
        run(pool, updateOrgPersonCommand, { orgPersonId: A_ALTO }),
      ).rejects.toBeInstanceOf(CommandInputError);
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest('seed.synthetic may set custom values', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    expect(
      await run(
        pool,
        updateOrgPersonCommand,
        { orgPersonId: A_TENOR, custom: { joined_on: '2019-09-01' } },
        asSystem('seed.synthetic'),
      ),
    ).toEqual({ changed: ['custom'] });
    expect(await customOf(migrator, A_TENOR)).toEqual({
      joined_on: '2019-09-01',
    });
  });
});
