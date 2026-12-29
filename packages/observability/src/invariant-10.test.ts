// Invariant 10 (docs/domain-model.md): `sensitive` values never appear in logs, Sentry events,
// emails, or push payloads. This test covers logs and
// Sentry. The notification email scenario (#68) runs alongside the transport
// scenarios in packages/mail/src/invariant-10.test.ts to keep the workspace acyclic.
// The template-preview scenario (#138) exercises the API, capture, MIME and log
// sinks together in apps/api/src/message-templates.test.ts for the same reason.
// The scheduled replay scenario (#61) in apps/api/src/replays.test.ts likewise
// checks the captured rows and logs together, including sensitive custom fields.
import { FixedClock, Temporal } from '@tactus/clock';
import {
  encodeInstant,
  schema,
  sensitiveColumns,
  SESSION_SETTINGS,
  type SensitiveColumn,
} from '@tactus/db';
import * as Sentry from '@sentry/node';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  createSyntheticTables,
  ORG_A as SYNTHETIC_ORG_A,
  ORG_A_PEOPLE,
  seedCustomFields,
  SYNTHETIC_ACTOR,
  SYNTHETIC_REQUEST_ID,
  seedSyntheticRows,
  syntheticChild,
  syntheticRows,
  syntheticSchema,
} from '@tactus/test-db/fixtures';
import { and, DrizzleQueryError, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Logger as GraphileLogger, runOnce } from 'graphile-worker';
import type { Client } from 'pg';
import { expect } from 'vitest';
import {
  AppError,
  createLogger,
  graphileLogFactory,
  redactionPolicy,
  type Logger,
  type RedactionPolicy,
} from './index.ts';
import { sentryOptions } from './sentry.ts';
import { canary, captureLogs, expectNoCanaries } from './testing.ts';

// Fixed, synthetic UUIDv7 values.
const ORG_A = '01920000-0000-7000-8000-00000000000a';
const ORG_B = '01920000-0000-7000-8000-00000000000b';
const ROW = '01920000-0000-7000-8000-0000000000c1';
// synthetic_child.phone is `personal` and synthetic_parent.label is `directory`: both must survive.
const PHONE = '555-0100';
const LABEL = 'synthetic parent label';

const NOT_NULL_VIOLATION = '23502';
const INVALID_TEXT_REPRESENTATION = '22P02';

interface Case {
  column: SensitiveColumn;
  canary: string;
}

/** A row as Drizzle returns it: TypeScript property names. */
const drizzleRow = ({ column, canary }: Case) => ({
  orgId: ORG_A,
  id: ROW,
  phone: PHONE,
  label: LABEL,
  [column.key]: canary,
});

/** A row as `pg` returns it: SQL column names. */
const pgRow = ({ column, canary }: Case) => ({
  org_id: ORG_A,
  id: ROW,
  phone: PHONE,
  label: LABEL,
  [column.name]: canary,
});

/**
 * Scenarios 1 and 2. Each logs the canary in one shape and returns what it handed the logger, for
 * the positive control. Errors use enumerable properties so `JSON.stringify` sees the canary too.
 */
const scenarios: Record<string, (log: Logger, c: Case) => unknown> = {
  'a Drizzle row (camelCase keys)': (log, c) => {
    const fields = { row: drizzleRow(c) };
    log.info(fields, 'drizzle row');
    return fields;
  },
  'a raw pg row (snake_case keys)': (log, c) => {
    const fields = { row: pgRow(c) };
    log.info(fields, 'pg row');
    return fields;
  },
  'rows nested in an array': (log, c) => {
    const fields = { rows: [drizzleRow(c), [pgRow(c)]] };
    log.info(fields, 'rows');
    return fields;
  },
  'an Error property': (log, c) => {
    const fields = {
      err: Object.assign(new Error('save failed'), drizzleRow(c)),
    };
    log.error(fields, 'error property');
    return fields;
  },
  'inside a cause': (log, c) => {
    const inner = Object.assign(new Error('inner'), { row: pgRow(c) });
    const fields = {
      err: Object.assign(new Error('outer'), {
        cause: Object.assign(new Error('middle'), { cause: inner }),
      }),
    };
    log.error(fields, 'cause');
    return fields;
  },
  'child() bindings': (log, c) => {
    const bindings = { row: drizzleRow(c), ...pgRow(c) };
    log.child(bindings).info('child');
    return bindings;
  },
  'a custom field under any key': (log, c) => {
    const fields = {
      custom: { favoriteHymn: c.canary },
      row: { ...drizzleRow(c), custom: { any_key: c.canary } },
    };
    log.info(fields, 'custom');
    return fields;
  },
};

async function failure(query: PromiseLike<unknown>): Promise<unknown> {
  try {
    await query;
  } catch (error) {
    return error;
  }
  throw new Error('expected the insert to fail');
}

dbTest(
  'invariant 10: sensitive values never appear in logs',
  async ({ freshDb }) => {
    const synthetic = sensitiveColumns(syntheticSchema);
    // Tables added from #30 onward are covered automatically.
    const production = sensitiveColumns(schema);
    expect(synthetic).toContainEqual({
      table: 'synthetic_child',
      key: 'privateNote',
      name: 'private_note',
    });
    // The audit tables copy whole rows, so their row columns are sensitive (#27).
    expect(production).toContainEqual({
      table: 'audit_log',
      key: 'newRow',
      name: 'new_row',
    });
    // customColumn() on productions and events (#32), the attendance note (#34), the audition notes
    // (#36), and the leave reason (#117).
    for (const table of ['production', 'event']) {
      expect(production).toContainEqual({
        table,
        key: 'custom',
        name: 'custom',
      });
    }
    expect(production).toContainEqual({
      table: 'attendance',
      key: 'attendanceNote',
      name: 'attendance_note',
    });
    expect(production).toContainEqual({
      table: 'audition',
      key: 'auditionNotes',
      name: 'audition_notes',
    });
    expect(production).toContainEqual({
      table: 'leave',
      key: 'leaveReason',
      name: 'leave_reason',
    });

    const cases: Case[] = [...synthetic, ...production].map((column) => ({
      column,
      canary: canary(column.name),
    }));
    const canaries = cases.map((c) => c.canary);
    const capture = captureLogs();
    const log = createLogger({
      clock: new FixedClock(Temporal.Instant.from('2026-10-23T12:00:00Z')),
      policy: redactionPolicy([...synthetic, ...production]),
      level: 'trace',
      destination: capture.destination,
    });

    const rawInputs: { scenario: string; c: Case; input: unknown }[] = [];
    for (const c of cases) {
      for (const [scenario, run] of Object.entries(scenarios)) {
        rawInputs.push({ scenario, c, input: run(log, c) });
      }
    }

    // Scenario 3: real database errors, which echo row values in their text.
    const privateNote = cases.find(
      (c) =>
        c.column.table === 'synthetic_child' &&
        c.column.name === 'private_note',
    );
    if (!privateNote)
      throw new Error('synthetic_child.private_note is missing');
    // The owner sees the failing row in `detail`; RLS or a missing SELECT grant would hide it.
    // Tenant tables force RLS even for their owner (#21), so lift that for this one table here.
    const migrator = await freshDb.migrator();
    await createSyntheticTables(migrator);
    await migrator.query(
      'alter table synthetic_child no force row level security',
    );
    const viaDrizzle = (parentId: string | null) =>
      failure(
        drizzle({ client: migrator })
          .insert(syntheticChild)
          .values({
            orgId: ORG_A,
            id: ROW,
            parentId: parentId as string,
            phone: PHONE,
            privateNote: privateNote.canary,
          }),
      );
    const viaPg = (parentId: string | null) =>
      failure(
        migrator.query(
          `insert into synthetic_child (org_id, id, parent_id, phone, private_note)
           values ($1, $2, $3, $4, $5)`,
          [ORG_B, ROW, parentId, PHONE, privateNote.canary],
        ),
      );
    // A null parent_id fails with the whole row in `detail`. The canary as a uuid fails with the
    // canary quoted in the message, as it would for any non-text sensitive column.
    const notNull = { drizzle: await viaDrizzle(null), pg: await viaPg(null) };
    const badInput = {
      drizzle: await viaDrizzle(privateNote.canary),
      pg: await viaPg(privateNote.canary),
    };
    for (const err of [notNull.drizzle, notNull.pg]) {
      log.error({ err }, 'insert failed: not null');
    }
    for (const err of [badInput.drizzle, badInput.pg]) {
      log.error({ err }, 'insert failed: bad input');
    }

    // Positive control: without redaction, every input contains its canary, so the check below
    // isn't vacuous, and Drizzle and Postgres really do echo the value.
    for (const { scenario, c, input } of rawInputs) {
      expect(JSON.stringify(input), `${scenario}: ${c.column.name}`).toContain(
        c.canary,
      );
    }
    const echoes = (code: string, field: 'detail' | 'message') => ({
      code,
      [field]: expect.stringContaining(privateNote.canary) as unknown,
    });
    for (const [error, code, field] of [
      [notNull, NOT_NULL_VIOLATION, 'detail'],
      [badInput, INVALID_TEXT_REPRESENTATION, 'message'],
    ] as const) {
      expect(error.drizzle).toBeInstanceOf(DrizzleQueryError);
      const { message, stack, cause } = error.drizzle as DrizzleQueryError;
      expect(message).toContain(privateNote.canary);
      expect(stack).toContain(privateNote.canary);
      expect(cause).toMatchObject(echoes(code, field));
      expect(error.pg).toMatchObject(echoes(code, field));
    }

    const records = capture.records();
    expect(records).toHaveLength(
      cases.length * Object.keys(scenarios).length + 4,
    );
    expectNoCanaries(capture.text(), canaries);
    expectNoCanaries(records, canaries);

    // Redaction is by key: personal and directory values are logged as is.
    expect(capture.text()).toContain(PHONE);
    expect(capture.text()).toContain(LABEL);
    // The errors stay useful.
    const failedQuery = expect.stringMatching(
      /^Failed query: insert into "synthetic_child"/,
    ) as unknown;
    const logged = (err: Record<string, unknown>) =>
      expect.objectContaining({
        err: expect.objectContaining(err) as unknown,
      }) as unknown;
    expect(records.slice(-4)).toEqual([
      logged({
        message: failedQuery,
        cause: expect.objectContaining({
          code: NOT_NULL_VIOLATION,
          column: 'parent_id',
        }) as unknown,
      }),
      logged({ code: NOT_NULL_VIOLATION, table: 'synthetic_child' }),
      logged({
        message: failedQuery,
        cause: expect.objectContaining({
          code: INVALID_TEXT_REPRESENTATION,
          message: 'invalid input syntax for type uuid',
        }) as unknown,
      }),
      logged({
        code: INVALID_TEXT_REPRESENTATION,
        message: 'invalid input syntax for type uuid',
      }),
    ]);
  },
);

// Scenario 4 (#27): the audit trigger's fail-closed errors, and audit rows read back from Postgres.
// The trigger's errors must not carry the written value in any field, even before redaction, and
// audit rows copy whole rows, `sensitive` values included.
dbTest(
  'invariant 10: audit trigger errors and audit rows never leak sensitive values',
  async ({ freshDb }) => {
    const capture = captureLogs();
    const log = createLogger({
      clock: new FixedClock(Temporal.Instant.from('2026-11-01T12:00:00Z')),
      policy: redactionPolicy([
        ...sensitiveColumns(syntheticSchema),
        ...sensitiveColumns(schema),
      ]),
      level: 'trace',
      destination: capture.destination,
    });
    const migrator = await freshDb.migrator();
    await createSyntheticTables(migrator);
    await seedSyntheticRows(migrator);
    const app = await freshDb.app();
    const parent = syntheticRows.parents.find((row) => row.orgId === ORG_A);
    if (!parent) throw new Error('the synthetic rows changed shape');

    const complete: Record<string, string> = {
      [SESSION_SETTINGS.orgId]: ORG_A,
      [SESSION_SETTINGS.actorKind]: 'person',
      [SESSION_SETTINGS.actorId]: SYNTHETIC_ACTOR,
      [SESSION_SETTINGS.requestId]: SYNTHETIC_REQUEST_ID,
      [SESSION_SETTINGS.now]: encodeInstant(
        Temporal.Instant.from('2026-11-01T12:00:00.123456Z'),
      ),
    };
    const without = (name: string) =>
      Object.fromEntries(Object.entries(complete).filter(([n]) => n !== name));
    const failing: Record<string, string>[] = [
      without(SESSION_SETTINGS.now),
      { ...complete, [SESSION_SETTINGS.now]: 'now' },
      without(SESSION_SETTINGS.actorKind),
      without(SESSION_SETTINGS.actorId),
      { ...complete, [SESSION_SETTINGS.requestId]: 'req-1' },
      {
        ...without(SESSION_SETTINGS.actorId),
        [SESSION_SETTINGS.actorKind]: 'anonymous',
        [SESSION_SETTINGS.requestId]: '',
      },
    ];
    const inserts = {
      drizzle: (client: Client, value: string) =>
        drizzle({ client }).insert(syntheticChild).values({
          orgId: ORG_A,
          id: ROW,
          parentId: parent.id,
          phone: PHONE,
          privateNote: value,
        }),
      pg: (client: Client, value: string) =>
        client.query(
          `insert into synthetic_child (org_id, id, parent_id, phone, private_note)
           values ($1, $2, $3, $4, $5)`,
          [ORG_A, ROW, parent.id, PHONE, value],
        ),
    };

    const canaries: string[] = [];
    for (const settings of failing) {
      for (const [via, insert] of Object.entries(inserts)) {
        const value = canary('private_note');
        canaries.push(value);
        await app.query('begin');
        for (const [name, setting] of Object.entries(settings)) {
          await app.query('select set_config($1, $2, true)', [name, setting]);
        }
        const err = await failure(insert(app, value));
        await app.query('rollback');
        const pgError = err instanceof DrizzleQueryError ? err.cause : err;
        expect(pgError, via).toMatchObject({
          code: 'P0001',
          message: expect.stringMatching(/^tactus_audit: /) as unknown,
        });
        // Before any redaction, the trigger's error holds no value in any field.
        expectNoCanaries(pgError, [value]);
        if (err instanceof DrizzleQueryError) {
          // Positive control: Drizzle echoes the params, so the value really was sent.
          expect(err.message).toContain(value);
        }
        log.error({ err }, 'audited write failed');
      }
    }

    // A real audit row with a canary in the sensitive column it copied.
    const value = canary('private_note');
    canaries.push(value);
    await app.query('begin');
    for (const [name, setting] of Object.entries(complete)) {
      await app.query('select set_config($1, $2, true)', [name, setting]);
    }
    await inserts.pg(app, value);
    await app.query('commit');
    const [viaDrizzle] = await asTenant(app, ORG_A, () =>
      drizzle({ client: app })
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.rowId, ROW)),
    );
    const viaPg = (
      await asTenant(app, ORG_A, () =>
        app.query('select * from audit_log where row_id = $1', [ROW]),
      )
    ).rows[0] as unknown;
    if (!viaDrizzle) throw new Error('expected an audit row');
    const inputs = [
      { row: viaDrizzle },
      { row: viaPg },
      { rows: [viaDrizzle, viaPg] },
      // Logged by itself, the copied row is still redacted by its own column names.
      { change: viaDrizzle.newRow },
    ];
    for (const fields of inputs) {
      // Positive control: the audit row really holds the canary.
      expect(
        JSON.stringify(fields, (_key, item: unknown) =>
          typeof item === 'bigint' ? item.toString() : item,
        ),
      ).toContain(value);
      log.info(fields, 'audit row');
    }

    expect(capture.records()).toHaveLength(
      failing.length * Object.keys(inserts).length + inputs.length,
    );
    expectNoCanaries(capture.text(), canaries);
    expectNoCanaries(capture.records(), canaries);
    // The errors stay useful.
    expect(capture.text()).toContain('tactus_audit: tactus.now is not set');
    expect(capture.text()).toContain(PHONE);
  },
);

// Scenario 5 (#116): a canary nested inside a real `org_person.custom`, read back from Postgres and
// logged as a whole row, as `custom` alone, in bindings, and inside a real Drizzle error. `custom` is
// redacted wholesale by key, and `org_person.custom` is a `sensitive` column, so the first test plants
// canaries in it too.
dbTest(
  'invariant 10: custom-field values never appear in logs',
  async ({ freshDb }) => {
    expect(sensitiveColumns(schema)).toContainEqual({
      table: 'org_person',
      key: 'custom',
      name: 'custom',
    });
    const capture = captureLogs();
    const log = createLogger({
      clock: new FixedClock(Temporal.Instant.from('2026-11-01T12:00:00Z')),
      policy: redactionPolicy(sensitiveColumns(schema)),
      level: 'trace',
      destination: capture.destination,
    });
    const migrator = await freshDb.migrator();
    await seedCustomFields(migrator);
    const [person] = ORG_A_PEOPLE;
    if (!person) throw new Error('the synthetic people changed shape');
    const value = canary('emergency_contact');
    const custom = { emergency_contact: value, voice_range: 'high' };
    const db = drizzle({ client: migrator, schema });
    const where = and(
      eq(schema.orgPerson.orgId, SYNTHETIC_ORG_A),
      eq(schema.orgPerson.id, person.id),
    );
    await asTenant(migrator, SYNTHETIC_ORG_A, () =>
      db.update(schema.orgPerson).set({ custom }).where(where),
    );
    const viaDrizzle = await asTenant(migrator, SYNTHETIC_ORG_A, () =>
      db.select().from(schema.orgPerson).where(where),
    );
    const viaPg = await asTenant(migrator, SYNTHETIC_ORG_A, () =>
      migrator.query('select * from org_person where id = $1', [person.id]),
    );
    // A real Drizzle error, whose message and params echo the custom value.
    const error = await asTenant(migrator, SYNTHETIC_ORG_A, () =>
      failure(
        db.insert(schema.orgPerson).values({
          orgId: SYNTHETIC_ORG_A,
          id: ROW,
          personId: null,
          givenName: null as unknown as string,
          sharedFields: [],
          overriddenFields: [],
          custom,
        }),
      ),
    );
    const [row] = viaDrizzle;
    if (!row) throw new Error('expected the OrgPerson');
    const inputs = [
      { row },
      { row: viaPg.rows[0] as unknown },
      { rows: [...viaDrizzle, ...(viaPg.rows as unknown[])] },
      { custom: row.custom },
      { orgPerson: { id: row.id, custom: row.custom } },
      { err: error },
    ];
    // Positive control: every input really holds the canary.
    expect(error).toBeInstanceOf(DrizzleQueryError);
    expect((error as DrizzleQueryError).message).toContain(value);
    for (const fields of inputs) {
      expect(
        JSON.stringify(fields, (_key, item: unknown) =>
          item instanceof Error
            ? { message: item.message, stack: item.stack }
            : item,
        ),
      ).toContain(value);
    }
    for (const fields of inputs.slice(0, -1)) log.info(fields, 'org person');
    log.error({ err: error }, 'insert failed');
    log.child({ custom: row.custom }).info('child');

    expect(capture.records()).toHaveLength(inputs.length + 1);
    expectNoCanaries(capture.text(), [value]);
    expectNoCanaries(capture.records(), [value]);
    // Redaction is by key: the row's directory values are still logged, and the error stays useful.
    expect(capture.text()).toContain(person.givenName);
    expect(capture.records()).toContainEqual(
      expect.objectContaining({
        err: expect.objectContaining({
          message: expect.stringMatching(
            /^Failed query: insert into "org_person"/,
          ) as unknown,
          cause: expect.objectContaining({ code: '23502' }) as unknown,
        }) as unknown,
      }),
    );
  },
);

// Scenario "worker" (#156): graphile-worker quotes a failed job's error, and hands its logger the
// job, payload included. Both go to the adapter, which keeps only the level and the scope's label.
dbTest(
  "invariant 10: graphile-worker's log lines never carry payloads or error text",
  async ({ freshDb }) => {
    const capture = captureLogs();
    const log = createLogger({
      clock: new FixedClock(Temporal.Instant.from('2026-11-01T12:00:00Z')),
      policy: redactionPolicy([]),
      level: 'trace',
      destination: capture.destination,
    });
    const payload = canary('job_payload');
    const message = canary('error_message');
    const unfiltered: unknown[] = [];
    const logger = new GraphileLogger((scope) => {
      const write = graphileLogFactory(log)(scope);
      return (level, text, meta) => {
        unfiltered.push(text, meta);
        write(level);
      };
    });
    const worker = await freshDb.worker();
    const add = (fail: boolean) =>
      worker.query(
        `select graphile_worker.add_job('synthetic.ping', $1::json)`,
        [JSON.stringify({ note: payload, fail })],
      );
    const pool = freshDb.workerPool();
    const drain = () =>
      runOnce({
        pgPool: pool,
        logger,
        noHandleSignals: true,
        taskList: {
          'synthetic.ping': (job) => {
            if ((job as { fail: boolean }).fail) throw new Error(message);
          },
        },
      });
    await add(false);
    await add(true);
    await drain();
    // The retry.
    await worker.query(
      `update graphile_worker._private_jobs set run_at = now() - interval '1 second'`,
    );
    await drain();

    // Positive control: graphile-worker really did hand both to its logger.
    const handed = JSON.stringify(unfiltered);
    expect(handed).toContain(payload);
    expect(handed).toContain(message);
    expect(capture.records()).toContainEqual(
      expect.objectContaining({
        level: 'error',
        msg: 'graphile-worker',
        scope: 'worker',
      }) as unknown,
    );
    expectNoCanaries(capture.text(), [payload, message]);
  },
);

// The Sentry sink (#50): the real SDK, built from sentryOptions(), with a capturing transport.

const DSN = 'https://public@o0.ingest.invalid/0';

/** A logger that writes nothing, to build each scenario's input. */
const silent = createLogger({
  clock: new FixedClock(Temporal.Instant.from('2026-11-01T12:00:00Z')),
  policy: redactionPolicy([]),
  destination: { write: () => undefined },
});

type Envelopes = string[];

function startSentry(policy: RedactionPolicy, hooks: boolean): Envelopes {
  const envelopes: Envelopes = [];
  const options = sentryOptions({
    dsn: DSN,
    environment: 'test',
    release: 'test',
    tracesSampleRate: 1,
    policy,
    transport: () => ({
      send: (envelope) => {
        envelopes.push(JSON.stringify(envelope));
        return Promise.resolve({});
      },
      flush: () => Promise.resolve(true),
    }),
  });
  if (!hooks) {
    delete options.beforeSend;
    delete options.beforeSendTransaction;
    delete options.beforeBreadcrumb;
    delete options.beforeSendSpan;
  }
  Sentry.getCurrentScope().clearBreadcrumbs();
  Sentry.getIsolationScope().clearBreadcrumbs();
  Sentry.init(options);
  return envelopes;
}

/** Everything the Sentry sink gets, for one canary. Returns once it's all sent. */
async function sendToSentry(c: Case, errors: unknown[]): Promise<void> {
  const value = c.canary;
  const { key, name } = c.column;
  const row = { [key]: value };
  for (const run of Object.values(scenarios)) {
    const input = run(silent, c) as { err?: unknown };
    Sentry.captureException(input.err ?? new Error('scenario'), {
      extra: { input },
    });
  }
  for (const err of errors) Sentry.captureException(err);
  // extraErrorDataIntegration copies an error's own properties into a context.
  Sentry.captureException(Object.assign(new Error('own properties'), row));
  Sentry.captureException(
    Object.assign(new Error('own snake_case'), { [name]: value, row }),
  );
  Sentry.captureException(
    new AppError('synthetic save failed', {
      details: { ...row, rows: [{ [name]: value }] },
      cause: new AppError('synthetic save failed', { details: row }),
    }),
  );
  // Sentry's stack parser reads `at …` anywhere in a message as a frame.
  Sentry.captureException(
    new Error(`Failed query: select 1\nparams: met at ${value}`),
  );

  Sentry.addBreadcrumb({
    category: 'http',
    data: { url: `https://app.invalid/a?q=${value}`, ...row },
  });
  Sentry.addBreadcrumb({ category: 'console', message: value });
  Sentry.addBreadcrumb({ category: 'custom', message: 'c', data: row });
  Sentry.withScope((scope) => {
    scope.addEventProcessor((event) => ({
      ...event,
      request: {
        method: 'POST',
        url: `https://app.invalid/a?q=${value}`,
        headers: { cookie: value, ...row },
        cookies: { session: value },
        data: row,
        query_string: `q=${value}`,
      },
    }));
    Sentry.captureMessage('a literal message', {
      extra: row,
      contexts: { row },
      tags: row,
      user: row,
    });
  });
  Sentry.startSpan(
    {
      name: `GET /a?q=${value}`,
      op: 'http.server',
      attributes: {
        'url.full': `https://app.invalid/a?q=${value}`,
        // As the SDK records an incoming request's cookies.
        'http.request.header.cookie.session': value,
        ...row,
      },
    },
    () => {
      Sentry.startSpan(
        {
          name: `GET https://app.invalid/a?q=${value}`,
          attributes: { 'http.url': `/a?q=${value}`, ...row },
        },
        () => undefined,
      );
    },
  );
  await Sentry.flush(5000);
}

dbTest(
  'invariant 10: sensitive values never appear in Sentry events',
  async ({ freshDb }) => {
    const synthetic = sensitiveColumns(syntheticSchema);
    const production = sensitiveColumns(schema);
    expect(production).toContainEqual({
      table: 'audit_log',
      key: 'newRow',
      name: 'new_row',
    });
    const policy = redactionPolicy([...synthetic, ...production]);
    const cases: Case[] = [...synthetic, ...production].map((column) => ({
      column,
      canary: canary(column.name),
    }));

    const migrator = await freshDb.migrator();
    await createSyntheticTables(migrator);
    await seedSyntheticRows(migrator);
    await migrator.query(
      'alter table synthetic_child no force row level security',
    );
    /** Real Drizzle and pg errors echoing `value`, each also at the end of a chain of causes. */
    const realErrors = async (value: string) => {
      const found: unknown[] = [];
      for (const parentId of [null, value]) {
        const viaDrizzle = await failure(
          drizzle({ client: migrator })
            .insert(syntheticChild)
            .values({
              orgId: ORG_A,
              id: ROW,
              parentId: parentId as string,
              phone: PHONE,
              privateNote: value,
            }),
        );
        const viaPg = await failure(
          migrator.query(
            `insert into synthetic_child (org_id, id, parent_id, phone, private_note)
             values ($1, $2, $3, $4, $5)`,
            [ORG_B, ROW, parentId, PHONE, value],
          ),
        );
        for (const err of [viaDrizzle, viaPg]) {
          found.push(
            err,
            new Error('outer', {
              cause: new Error('middle', { cause: err }),
            }),
            Object.assign(new Error('holds it'), { inner: err }),
            new AggregateError([err], 'several'),
          );
        }
      }
      return found;
    };

    // The audit-trail scenario (#27): a trigger error, and an audit row read back.
    const app = await freshDb.app();
    const parent = syntheticRows.parents.find((row) => row.orgId === ORG_A);
    if (!parent) throw new Error('the synthetic rows changed shape');
    const auditValue = canary('private_note');
    const insert = `insert into synthetic_child (org_id, id, parent_id, phone, private_note)
       values ($1, $2, $3, $4, $5)`;
    const values = [ORG_A, ROW, parent.id, PHONE, auditValue];
    await app.query('begin');
    await app.query('select set_config($1, $2, true)', [
      SESSION_SETTINGS.orgId,
      ORG_A,
    ]);
    const triggerError = await failure(app.query(insert, values));
    await app.query('rollback');
    await app.query('begin');
    for (const [name, setting] of [
      [SESSION_SETTINGS.orgId, ORG_A],
      [SESSION_SETTINGS.actorKind, 'person'],
      [SESSION_SETTINGS.actorId, SYNTHETIC_ACTOR],
      [SESSION_SETTINGS.requestId, SYNTHETIC_REQUEST_ID],
      [
        SESSION_SETTINGS.now,
        encodeInstant(Temporal.Instant.from('2026-11-01T12:00:00Z')),
      ],
    ] as const) {
      await app.query('select set_config($1, $2, true)', [name, setting]);
    }
    await app.query(insert, values);
    await app.query('commit');
    const audit = (
      await asTenant(app, ORG_A, () =>
        app.query('select * from audit_log where row_id = $1', [ROW]),
      )
    ).rows[0] as Record<string, unknown>;
    expect(JSON.stringify(audit)).toContain(auditValue);
    const sendAudit = async () => {
      Sentry.captureException(triggerError);
      Sentry.captureException(Object.assign(new Error('audit'), { audit }), {
        extra: { row: audit, change: audit['new_row'] },
      });
      await Sentry.flush(5000);
    };

    const errors = new Map<Case, unknown[]>();
    for (const c of cases) {
      if (c.column.table === 'synthetic_child') {
        errors.set(c, await realErrors(c.canary));
      }
    }
    expect(errors.size).toBeGreaterThan(0);
    const run = async (envelopes: Envelopes) => {
      for (const c of cases) await sendToSentry(c, errors.get(c) ?? []);
      await sendAudit();
      await Sentry.close(5000);
      return envelopes;
    };
    const canaries = [...cases.map((c) => c.canary), auditValue];

    // Positive control: without the hooks, every canary reaches the transport.
    const raw = (await run(startSentry(policy, false))).join('\n');
    expect(canaries.filter((value) => !raw.includes(value))).toEqual([]);

    const sent = await run(startSentry(policy, true));
    expectNoCanaries(sent, canaries);
    const text = sent.join('\n');
    // Quoted as in a tag or a message: Sentry's source context quotes this file too.
    expect(text).not.toContain('"scrub_failed":"true"');
    expect(text).toContain('"message":"a literal message"');
    expect(text).toContain('"value":"synthetic save failed"');
    expect(text).toContain('"type":"transaction"');
    expect(text).toContain(PHONE);
  },
  120_000,
);
