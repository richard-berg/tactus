import { readdir, readFile } from 'node:fs/promises';
import * as commands from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema, uuidv7 } from '@tactus/db';
import { ImportJson, MondayConfig } from '@tactus/domain';
import { GuardError, type GuardErrorCode } from '@tactus/http-guard';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { SecretStoreError } from '@tactus/secrets';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedOrgs,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  ORG_A_PEOPLE,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test, vi } from 'vitest';
import type { z } from 'zod';
import { defaultImportRegistration, importSchemaRegistry } from './api.ts';
import {
  fakeClassification,
  fakeJobStage,
  fakeWriter,
} from './framework/testing.ts';
import {
  ImportError,
  createImportRegistry,
  defineStage,
  identityStage,
  importFlagsFromEnv,
  importMapping,
} from './index.ts';
import { candidate } from './identity/testing.ts';
import { failure } from './jobs/errors.ts';
import {
  clock,
  create,
  current,
  fixture,
  password,
  person,
} from './fixtures/lifecycle.ts';
import { Deadline } from './jobs/connector.ts';

const connection = {
  secretRef: 'file:tactus-import-' + ORG_A + '-0123456789ab',
  sourceId: ORG_A,
};
const testOptions = { runId: ORG_A };
const retry = () => new ImportError('timeout', { retryable: true });

dbTest(
  'full review, reset, commit and snapshot disposal with system audits',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const app = await freshDb.app();
    async function drain(phase: 'fetch' | 'map' | 'commit') {
      // Only jobs write to this private database during a drain. Use a
      // transaction boundary because the admin and jobs share a fixed clock.
      const {
        rows: [before],
      } = await app.query<{ xid: string }>(
        'select pg_current_xact_id()::text as xid',
      );
      await f.drain();
      const { rows } = await asTenant(app, ORG_A, () =>
        app.query<{ activity: string | null; table_name: string | null }>(
          `select a.table_name, a.changed_columns, a.actor_kind, a.actor_purpose,
                  e.actor_kind as event_actor, e.actor_purpose as event_purpose, e.source,
                  case when e.type = 'import.run_status_changed' then e.payload->>'to'
                       else e.type end as activity
             from audit_log a
             full join domain_event e using (org_id, xact_id)
            where org_id = $1 and xact_id > $2`,
          [ORG_A, before?.xid],
        ),
      );
      const groups = Map.groupBy(rows, (row) => row.activity);
      function check(
        activity: string,
        purpose: string,
        source: 'system' | 'import',
        ...tables: string[]
      ) {
        const writes = groups.get(activity) ?? [];
        for (const table of tables)
          expect(
            writes.map((row) => row.table_name),
            activity,
          ).toContain(table);
        for (const row of writes) {
          if (row.table_name !== null)
            expect(row, activity).toMatchObject({
              actor_kind: 'system',
              actor_purpose: purpose,
            });
          expect(row, activity).toMatchObject({
            event_actor: 'system',
            event_purpose: purpose,
            source,
          });
        }
        groups.delete(activity);
      }
      if (phase === 'fetch') {
        check(
          'import.source_checked',
          'job.import.check_source',
          'system',
          'import_source',
        );
        check('fetching', 'job.import.fetch', 'system', 'import_run');
        check(
          'import.source_fetched',
          'job.import.fetch',
          'system',
          'import_source',
          'import_run',
        );
        check('mapping', 'job.import.fetch', 'system', 'import_run');
        // Only progress reports can write without a domain event.
        const progress = groups.get(null) ?? [];
        expect(progress.length).toBeGreaterThan(0);
        for (const row of progress)
          expect(row).toMatchObject({
            table_name: 'import_run',
            changed_columns: ['progress'],
            actor_kind: 'system',
            actor_purpose: 'job.import.fetch',
            event_actor: null,
          });
        groups.delete(null);
      }
      // Commit reruns mapping under its own job purpose before writing batches.
      const mapper =
        phase === 'commit' ? 'job.import.commit' : 'job.import.map';
      check('import.mapping_recorded', mapper, 'import', 'import_review_item');
      if (phase === 'commit') {
        check(
          'import.batch_committed',
          'import.commit',
          'import',
          'synthetic_parent',
          'external_ref',
        );
        check('committed', 'job.import.commit', 'system', 'import_run');
      } else check('awaiting_review', 'job.import.map', 'system', 'import_run');
      expect([...groups.keys()]).toEqual([]);
    }
    const { sourceId } = await f.ready();
    const { runId } = await f.start();
    expect(await f.row('import_run')).toMatchObject({
      status: 'queued',
      started_by: PERSON_LINKED,
      org_name: 'Synthetic Org A',
      time_zone: 'America/New_York',
    });
    const queued = await f.query(
      'select payload from graphile_worker._private_jobs',
    );
    await drain('fetch');
    expectNoCanaries(
      [
        queued,
        await f.query(
          "select payload from domain_event where type like 'import.%'",
        ),
        f.logs.text(),
      ],
      ['Synthetic Org A', 'America/New_York'],
    );
    expect(await f.row('import_source')).toMatchObject({
      connection_status: 'ok',
    });
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
    });
    await expect(
      f.execute(commands.ensureImportProfileCommand, { preset: 'cantori' }),
    ).rejects.toMatchObject({ code: 'run_active' });
    expect(
      await f.execute(commands.ensureImportProfileCommand, {
        preset: 'generic',
      }),
    ).toEqual({
      profileId: (await f.row('import_run'))?.profile_id,
    });
    expect(await f.query('select preset from import_profile')).toEqual([
      { preset: 'generic' },
    ]);
    expect((await f.row('import_source'))?.last_fetched_at).toBeTruthy();
    expect(f.objects.keys()).toHaveLength(2);
    await expect(
      f.execute(commands.commitImportRunCommand, { runId }),
    ).rejects.toMatchObject({ code: 'review_pending' });
    const reviewItemId = (await f.row('import_review_item'))?.id;
    const decisions = [{ reviewItemId, value: true }];
    await expect(
      f.execute(commands.recordImportDecisionsCommand, {
        runId,
        decisions: [...decisions, { reviewItemId, value: 'bad' }],
      }),
    ).rejects.toMatchObject({
      code: 'invalid_value',
      status: 422,
      problemDetails: { index: 1 },
    });
    expect(await f.query('select * from import_decision')).toEqual([]);
    await expect(
      f.execute(commands.recordImportDecisionsCommand, {
        runId,
        decisions: [{ reviewItemId: ORG_B, value: true }],
      }),
    ).rejects.toBeInstanceOf(commands.CommandNotFound);
    await f.execute(commands.recordImportDecisionsCommand, {
      runId,
      decisions,
    });
    expect(await f.row('import_review_item')).toMatchObject({
      status: 'decided',
    });
    await drain('map');
    await f.execute(commands.resetImportDecisionsCommand, {
      runId,
      reviewItemIds: [reviewItemId],
    });
    await drain('map');
    expect(await f.row('import_review_item')).toMatchObject({
      status: 'pending',
    });
    await f.execute(commands.recordImportDecisionsCommand, {
      runId,
      decisions,
    });
    await drain('map');
    await f.execute(commands.commitImportRunCommand, { runId });
    await expect(
      f.execute(commands.ensureImportProfileCommand, { preset: 'cantori' }),
    ).rejects.toMatchObject({ code: 'run_active' });
    await expect(
      f.execute(commands.cancelImportRunCommand, { runId }),
    ).rejects.toMatchObject({ code: 'run_not_cancellable' });
    await drain('commit');
    expect((await f.row('import_run'))?.finished_at).toBeTruthy();
    expect(await f.row('import_run')).toMatchObject({
      status: 'committed',
      counts: { entities: { synthetic_parent: { created: 1 } } },
    });
    expect(f.objects.keys()).toEqual([]);
    expect(
      await f.query(
        "select id from domain_event where type='import.profile_saved'",
      ),
    ).toHaveLength(1);
    expect(
      (
        await f.query(
          "select payload->>'to' as status from domain_event where type='import.run_status_changed' order by xact_id,seq",
        )
      ).map((r) => r.status),
    ).toEqual([
      'fetching',
      'mapping',
      'awaiting_review',
      'mapping',
      'awaiting_review',
      'mapping',
      'awaiting_review',
      'mapping',
      'awaiting_review',
      'committing',
      'committed',
    ]);
    await expect(
      f.execute(commands.deleteImportSourceCommand, { sourceId }),
    ).rejects.toMatchObject({ code: 'source_has_refs' });
    await expect(f.start()).rejects.toMatchObject({ code: 'wipe_required' });
    await expect(
      f.execute(commands.startImportRunCommand, {
        mode: 'replay',
        autoCommit: true,
      }),
    ).rejects.toMatchObject({ code: 'wipe_required' });
    expect(await f.query('select status from import_run')).toEqual([
      { status: 'committed' },
    ]);
  },
);

dbTest(
  'decision batches reject top-level null and invalid PostgreSQL text after kind validation',
  async ({ freshDb }) => {
    const marker = canary('decision');
    const kind = {
      ...fakeClassification,
      value: ImportJson.transform((value) => {
        if (value === 'empty') return null;
        return value === marker ? marker + '\0' : value;
      }),
    };
    const stage = defineStage({
      name: 'fake.labels',
      after: [],
      kinds: [kind],
      run(input) {
        for (const key of ['a', 'b']) {
          input.decide(kind, {
            subjectKey: key,
            subject: key,
            proposal: { label: key },
            defaultValue: key,
            blocking: true,
            sortKey: key,
          });
        }
        return Promise.resolve({ writes: [] });
      },
    });
    const f = await fixture(freshDb, { stages: [stage] });
    await f.ready();
    const { runId } = await f.start();
    await f.drain();
    const [first, second] = await f.query(
      'select id from import_review_item order by subject_key',
    );
    const record = (value: unknown) =>
      f.execute(commands.recordImportDecisionsCommand, {
        runId,
        decisions: [
          { reviewItemId: first?.id, value: '𝄞' },
          { reviewItemId: second?.id, value },
        ],
      });
    for (const invalid of [
      null,
      'empty', // The kind turns this into a top-level null.
      marker, // The kind adds a NUL to this otherwise valid input.
      marker + '\0',
      { labels: [marker + '\ud800'] },
      [{ label: marker + '\udc00' }],
      { labels: [{ [marker + '\0']: true }] },
      [{ [marker + '\ud800']: false }],
    ]) {
      const error = await record(invalid).catch((error: unknown) => error);
      expectNoCanaries([error, f.logs.text()], [marker]);
      expect(error).toBeInstanceOf(commands.CommandRejected);
      expect(error).toMatchObject({
        code: 'invalid_value',
        status: 422,
        problemDetails: { index: 1 },
      });
    }
    expect(await f.query('select id from import_decision')).toEqual([]);
    expect(await f.query('select status from import_review_item')).toEqual([
      { status: 'pending' },
      { status: 'pending' },
    ]);
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
    });
    expect(
      await f.query(
        "select id from domain_event where type='import.decisions_recorded'",
      ),
    ).toEqual([]);
    expect(
      await f.query(
        "select id from graphile_worker.jobs where task_identifier='import.map'",
      ),
    ).toEqual([]);

    const value = { labels: [{ '🎵': '𝄢', note: null }, null, '123'] };
    await record(value);
    expect(
      await f.query('select value from import_decision order by subject_key'),
    ).toEqual([{ value: '𝄞' }, { value }]);
    await f.drain();
    await f.execute(commands.resetImportDecisionsCommand, {
      runId,
      reviewItemIds: [first?.id, second?.id],
    });
    const decisionEvent = {
      actor_kind: 'person',
      actor_id: PERSON_LINKED,
      source: 'admin',
      payload: { runId, count: 2 },
    };
    expect(
      await f.query(
        `select command, actor_kind, actor_id, source, payload
           from domain_event
          where org_id = tactus_org_id() and type = 'import.decisions_recorded'
          order by xact_id, seq`,
      ),
    ).toEqual([
      { ...decisionEvent, command: 'import.record_decisions' },
      { ...decisionEvent, command: 'import.reset_decisions' },
    ]);
  },
);

dbTest(
  'a second admin cannot record or reset a stale dependent proposal after remapping',
  async ({ freshDb }) => {
    const kind = { ...fakeClassification, kind: 'fake.dependent' };
    const dependent = defineStage({
      name: 'fake.follow',
      after: [fakeJobStage.name],
      kinds: [kind],
      run(input) {
        const included = input.prior<unknown[]>(fakeJobStage.name).length > 0;
        input.decide(kind, {
          subjectKey: 'roster',
          subject: { included },
          proposal: { label: included ? 'Include' : 'Exclude' },
          defaultValue: false,
          blocking: true,
          sortKey: '1',
        });
        return Promise.resolve({ writes: [] });
      },
    });
    const f = await fixture(freshDb, { stages: [fakeJobStage, dependent] });
    const orgPersonId = ORG_A_PEOPLE[3]?.id;
    await f.execute(
      commands.linkOrgPersonCommand,
      { orgPersonId, personId: PERSON_UNLINKED, sharedFields: [] },
      { actor: { kind: 'person', id: SYNTHETIC_OPERATOR } },
    );
    await f.execute(commands.grantRoleCommand, {
      orgPersonId,
      role: 'org_admin',
    });
    const secondAdmin = {
      actor: { kind: 'person', id: PERSON_UNLINKED },
    } as const;
    await f.ready();
    const { runId } = await f.start();
    await f.drain();
    const item = async (kind: string) => {
      const rows = await f.query(
        'select id, kind, fingerprint, status from import_review_item',
      );
      const row = rows.find((r) => r.kind === kind);
      if (!row) throw new Error('Missing synthetic review');
      return row;
    };
    const identity = await item('fake.identity');
    const prior = await item(kind.kind);
    const record = (
      reviewItemId: unknown,
      value: boolean,
      admin: Partial<commands.CommandContext> = {},
    ) =>
      f.execute(
        commands.recordImportDecisionsCommand,
        { runId, decisions: [{ reviewItemId, value }] },
        admin,
      );
    const reset = (id: unknown) =>
      f.execute(
        commands.resetImportDecisionsCommand,
        { runId, reviewItemIds: [id] },
        secondAdmin,
      );

    await record(prior.id, true, secondAdmin);
    await f.drain();
    expect(await item(kind.kind)).toMatchObject({
      id: prior.id,
      status: 'decided',
    });
    await record(identity.id, false);
    await f.drain();
    expect((await f.row('import_run'))?.counts).toHaveProperty('planned', {});
    const next = await item(kind.kind);
    expect(next.id).not.toEqual(prior.id);
    expect(next.fingerprint).not.toEqual(prior.fingerprint);
    expect(next.status).toBe('pending');
    expect((await item('fake.identity')).id).toBe(identity.id);
    await expect(record(prior.id, true, secondAdmin)).rejects.toBeInstanceOf(
      commands.CommandNotFound,
    );
    // The current pending item has no matching answer to reset. A choice
    // for the earlier fingerprint is still available if its facts recur.
    await reset(next.id);
    await f.drain();
    expect(
      await f.query(
        "select value, fingerprint from import_decision where kind='fake.dependent'",
      ),
    ).toEqual([{ value: true, fingerprint: prior.fingerprint }]);
    await record(next.id, false);
    await f.drain();
    await expect(reset(prior.id)).rejects.toBeInstanceOf(
      commands.CommandNotFound,
    );
    expect(
      await f.query(
        "select value, fingerprint from import_decision where kind='fake.dependent'",
      ),
    ).toEqual([{ value: false, fingerprint: next.fingerprint }]);
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
    });
    await reset(next.id);
    await f.drain();
    expect(await item(kind.kind)).toMatchObject({
      id: next.id,
      status: 'pending',
    });
  },
);

dbTest(
  'identity partitions must cover the current members exactly once before any decision is saved',
  async ({ freshDb }) => {
    const members = [
      candidate('a', {
        exclusiveGroup: 'cg',
        displayName: 'Unrelated Name',
        emails: [person.email],
      }),
      candidate('b', {
        exclusiveGroup: 'board',
        emails: [person.email],
        precedence: 2,
      }),
      candidate('c', { exclusiveGroup: 'cg' }),
    ];
    const identity = identityStage(
      members.map((member) => ({
        sourceKind: 'choirgenius',
        recordKind: 'choirgenius.person',
        toCandidate: (_record, source) => ({
          ...member,
          key: { ...member.key, sourceId: source.id },
        }),
      })),
    );
    const f = await fixture(freshDb, { stages: [identity] });
    const { sourceId } = await f.ready();
    const { runId } = await f.start();
    await f.drain();
    const items = await f.query('select id, kind from import_review_item');
    const reviewItemId = items.find((i) => i.kind === 'identity.partition')?.id;
    const linkId = items.find((i) => i.kind === 'identity.link')?.id;
    const key = (id: string) => ({ sourceId, type: 'fake.person', id });
    const mixedCase = { ...key('a'), sourceId: sourceId.toUpperCase() };
    const record = (value: unknown) =>
      f.execute(commands.recordImportDecisionsCommand, {
        runId,
        decisions: [
          { reviewItemId: linkId, value: 'same' },
          { reviewItemId, value },
        ],
      });
    for (const invalid of [
      [[key('a')]],
      [[key('a'), key('b')], [mixedCase]],
      [[key('a'), key('b')], [key('x')]],
      [[{ ...mixedCase, ['__proto__']: password }], [key('b'), key('c')]],
    ]) {
      await expect(record(invalid)).rejects.toMatchObject({
        code: 'invalid_value',
        status: 422,
        problemDetails: { index: 1 },
      });
      expect(await f.query('select id from import_decision')).toEqual([]);
      expect(await f.row('import_run')).toMatchObject({
        status: 'awaiting_review',
      });
    }
    await record([[mixedCase], [key('b'), key('c')]]);
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
    });
    expect(
      await f.query(
        "select status from import_review_item where kind='identity.partition'",
      ),
    ).toEqual([{ status: 'decided' }]);
    await f.execute(commands.resetImportDecisionsCommand, {
      runId,
      reviewItemIds: [reviewItemId],
    });
    await f.drain();
    expect(
      await f.query(
        "select status from import_review_item where kind='identity.partition'",
      ),
    ).toEqual([{ status: 'pending' }]);
  },
);

dbTest(
  'commit reads the completed upload after an evaluation wipe removes the fetch event',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { sourceId } = await f.ready();
    const run = await f.start();
    await f.drain();
    const reviewItemId = (await f.row('import_review_item'))?.id;
    await f.execute(commands.recordImportDecisionsCommand, {
      ...run,
      decisions: [{ reviewItemId, value: true }],
    });
    await f.drain();
    await f.execute(commands.commitImportRunCommand, run);
    const [fetched] = await f.query(
      "select payload->>'uploadId' as upload from domain_event where type='import.source_fetched'",
    );
    expect(fetched?.upload).toBeTruthy();
    const wipe = commands.defineCommand({
      type: 'synthetic.wipe',
      scope: 'org',
      wipeIsolation: true,
      input: commands.commitImportRunCommand.input,
      authorize: (tx, ctx, input) =>
        commands.commitImportRunCommand.authorize(tx, ctx, input),
      async handler(tx) {
        await commands.wipeOrgData(tx, ORG_A);
        await tx.emit({
          type: 'org_settings.updated',
          changed: ['help_position_id'],
        });
      },
    });
    await f.execute(wipe, run);
    expect(
      await f.query(
        "select id from domain_event where type='import.source_fetched'",
      ),
    ).toEqual([]);
    expect(await f.row('import_run')).toMatchObject({
      status: 'committing',
      uploads: { [sourceId]: fetched?.upload },
    });
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({
      status: 'committed',
      counts: { entities: { synthetic_parent: { created: 1 } } },
    });
    expect(f.objects.keys()).toEqual([]);
  },
);

for (const binding of ['credentials', 'imported references']) {
  dbTest(
    'ChoirGenius locks the site after ' +
      binding +
      ' but permits label and history edits',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const context = {
        imports: createImportRegistry({
          stages: [],
          flags: importFlagsFromEnv({}),
        }),
      };
      await f.execute(commands.ensureImportProfileCommand, {
        preset: 'generic',
      });
      const initial = {
        baseUrl: 'https://first.choirgenius.com',
        historyFrom: '2025-01-01',
      };
      const { sourceId } = await f.execute(
        commands.createImportSourceCommand,
        { ...create, config: initial },
        context,
      );
      const update = (config: typeof initial, label?: string) =>
        f.execute(
          commands.updateImportSourceCommand,
          { sourceId, config, label },
          context,
        );
      const site = { ...initial, baseUrl: 'https://second.choirgenius.com' };
      await update(site);
      if (binding === 'credentials') {
        await f.execute(
          commands.setImportSourceSecretCommand,
          {
            sourceId,
            secretRef: await f.credential(sourceId),
          },
          context,
        );
      } else {
        await asTenant(f.migrator, ORG_A, () =>
          drizzle({ client: f.migrator })
            .insert(schema.externalRef)
            .values({
              id: uuidv7(clock),
              orgId: ORG_A,
              sourceId,
              externalType: 'cg.account',
              externalId: '1',
              entityType: 'synthetic_person',
              entityId: SYNTHETIC_ACTOR,
            }),
        );
      }
      const before = await f.row('import_source');
      expect(before).toMatchObject({ config: site });
      await expect(update(initial, 'Rejected')).rejects.toMatchObject({
        code: 'invalid_config',
        status: 422,
      });
      expect(await f.row('import_source')).toEqual(before);
      const history = {
        baseUrl: site.baseUrl + '/',
        historyFrom: '2024-01-01',
      };
      await update(history, 'Renamed');
      expect(await f.row('import_source')).toMatchObject({
        config: history,
        label: 'Renamed',
        connection_status: 'untested',
      });
      expect(
        await f.query(
          "select id from domain_event where type='import.source_updated'",
        ),
      ).toHaveLength(2);
      expect(f.http).not.toHaveBeenCalled();
    },
  );
}

dbTest(
  'source labels reject NUL and unpaired surrogates on creation and update',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.execute(commands.ensureImportProfileCommand, { preset: 'generic' });
    const marker = canary('source-label');
    const rejectInvalid = async (save: (label: string) => Promise<unknown>) => {
      for (const invalid of ['\0', '\ud800', '\udc00']) {
        const error = await save(marker + invalid).catch(
          (error: unknown) => error,
        );
        expectNoCanaries([error, f.logs.text()], [marker]);
        expect(error).toBeInstanceOf(commands.CommandInputError);
        expect(error).toMatchObject({
          issues: [{ path: ['label'], code: 'custom' }],
        });
      }
    };
    const add = (label: string) =>
      f.execute(commands.createImportSourceCommand, { ...create, label });
    await rejectInvalid(add);
    expect(await f.query('select id from import_source')).toEqual([]);
    const { sourceId } = await add('  𝄞  ');
    const rename = (label: string) =>
      f.execute(commands.updateImportSourceCommand, { sourceId, label });
    await rejectInvalid(rename);
    expect(await f.row('import_source')).toMatchObject({ label: '𝄞' });
    expect(
      await f.query(
        "select id from domain_event where type='import.source_updated'",
      ),
    ).toEqual([]);
    await rename('  𝄢  ');
    expect(await f.row('import_source')).toMatchObject({ label: '𝄢' });
  },
);

dbTest(
  'source commands reject unknown keys and invalid text added by a Monday config transform',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    f.flags(true);
    await f.execute(commands.ensureImportProfileCommand, { preset: 'generic' });
    const context = (schema: z.ZodType) => ({
      imports: {
        ...f.ctx.imports,
        configurations: new Map([['monday', schema] as const]),
      },
    });
    const source = { label: 'Synthetic', connector: 'monday' };
    const valid = { workspaceId: '1', columns: { voicePart: '__proto__' } };
    await expect(
      f.execute(
        commands.createImportSourceCommand,
        { ...source, config: { ...valid, ['__proto__']: () => password } },
        context(MondayConfig),
      ),
    ).rejects.toMatchObject({
      code: 'invalid_input',
      issues: [{ path: ['config'], code: 'custom' }],
    });
    const attempts = [
      {
        config: { workspaceId: '2', ['__proto__']: password },
        schema: MondayConfig,
      },
      {
        config: { workspaceId: '2', columns: { ['__proto__']: password } },
        schema: MondayConfig,
      },
      ...['\0', '\ud800', '\udc00'].map((suffix) => ({
        config: valid,
        schema: MondayConfig.transform((parsed) => ({
          ...parsed,
          columns: { voicePart: password + suffix },
        })),
      })),
    ];
    async function reject(sourceId?: string) {
      for (const { config, schema } of attempts) {
        const result = sourceId
          ? f.execute(
              commands.updateImportSourceCommand,
              { sourceId, config },
              context(schema),
            )
          : f.execute(
              commands.createImportSourceCommand,
              { ...source, config },
              context(schema),
            );
        const error = await result.catch((error: unknown) => error);
        expect(error).toMatchObject({ code: 'invalid_config', status: 422 });
        expectNoCanaries([error, f.logs.text()], [password]);
      }
    }
    await reject();
    const { sourceId } = await f.execute(
      commands.createImportSourceCommand,
      { ...source, config: valid },
      context(MondayConfig),
    );
    await reject(sourceId);
    expect((await f.row('import_source'))?.config).toEqual(
      MondayConfig.parse(valid),
    );
  },
);

dbTest(
  'a connector cannot add invalid PostgreSQL text to a source configuration',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { sourceId } = await f.createSource();
    const marker = canary('config');
    const config = f.connector.configSchema.transform(() => ({
      pageSize: 2,
      override: { [marker + '\0']: true },
    }));
    const imports = {
      ...f.ctx.imports,
      configurations: new Map([['choirgenius', config] as const]),
    };
    const error = await f
      .execute(
        commands.updateImportSourceCommand,
        { sourceId, config: { pageSize: 2 } },
        { imports },
      )
      .catch((error: unknown) => error);
    expect(error).toMatchObject({ code: 'invalid_config', status: 422 });
    expectNoCanaries([error, f.logs.text()], [marker]);
    expect((await f.row('import_source'))?.config).toEqual(create.config);
  },
);

dbTest(
  'profile, config, credentials, check, replacement and delete enforce source contracts',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { execute } = f;
    await expect(
      execute(commands.createImportSourceCommand, create),
    ).rejects.toMatchObject({ code: 'profile_missing' });
    await expect(f.start()).rejects.toMatchObject({ code: 'no_sources' });
    const { sourceId } = await f.createSource();
    await execute(commands.ensureImportProfileCommand, { preset: 'cantori' });
    await execute(commands.ensureImportProfileCommand, { preset: 'cantori' });
    await execute(commands.updateImportSourceCommand, {
      sourceId,
      config: create.config,
    });
    expect(await f.query('select preset from import_profile')).toEqual([
      { preset: 'cantori' },
    ]);
    await expect(
      execute(commands.createImportSourceCommand, create),
    ).rejects.toMatchObject({ code: 'source_exists' });
    await expect(
      execute(commands.createImportSourceCommand, {
        ...create,
        config: { ...create.config, extra: 1 },
      }),
    ).rejects.toMatchObject({ code: 'invalid_config', status: 422 });
    await expect(
      execute(commands.updateImportSourceCommand, {
        sourceId,
        config: { bad: true },
      }),
    ).rejects.toMatchObject({ code: 'invalid_config' });
    await expect(
      execute(commands.createImportSourceCommand, {
        ...create,
        connector: 'monday',
      }),
    ).rejects.toMatchObject({ code: 'connector_disabled' });
    await expect(
      execute(commands.checkImportSourceCommand, { sourceId }),
    ).rejects.toMatchObject({ code: 'credentials_missing' });
    await expect(f.start()).rejects.toMatchObject({
      code: 'credentials_missing',
    });
    for (const secretRef of ['bad', connection.secretRef])
      await expect(
        execute(commands.setImportSourceSecretCommand, { sourceId, secretRef }),
      ).rejects.toMatchObject({ code: 'invalid_config' });
    const first = await f.credential(sourceId, 'wrong');
    expect(
      await execute(commands.setImportSourceSecretCommand, {
        sourceId,
        secretRef: first,
      }),
    ).toEqual({ previousSecretRef: null });
    await f.drain();
    expect(await f.row('import_source')).toMatchObject({
      connection_status: 'auth_failed',
    });
    const next = await f.credential(sourceId);
    expect(
      await execute(commands.setImportSourceSecretCommand, {
        sourceId,
        secretRef: next,
      }),
    ).toEqual({ previousSecretRef: first });
    await execute(commands.checkImportSourceCommand, { sourceId });
    await f.drain();
    expect(await f.row('import_source')).toMatchObject({
      connection_status: 'ok',
    });
    await execute(commands.updateImportSourceCommand, {
      sourceId,
      label: 'Second',
    });
    expect(await f.row('import_source')).toMatchObject({
      connection_status: 'ok',
      label: 'Second',
    });
    await execute(commands.updateImportSourceCommand, {
      sourceId,
      config: { pageSize: 2 },
    });
    expect(await f.row('import_source')).toMatchObject({
      connection_status: 'untested',
    });
    const { runId } = await f.start();
    for (const attempt of [
      f.start,
      () => execute(commands.ensureImportProfileCommand, { preset: 'generic' }),
      () =>
        execute(commands.createImportSourceCommand, {
          ...create,
          connector: 'monday',
        }),
      () =>
        execute(commands.updateImportSourceCommand, {
          sourceId,
          label: 'busy',
        }),
      () => execute(commands.deleteImportSourceCommand, { sourceId }),
    ])
      await expect(attempt()).rejects.toMatchObject({ code: 'run_active' });
    await expect(
      execute(commands.commitImportRunCommand, { runId }),
    ).rejects.toMatchObject({ code: 'run_not_reviewable' });
    await expect(
      execute(commands.resetImportDecisionsCommand, {
        runId,
        reviewItemIds: [sourceId],
      }),
    ).rejects.toMatchObject({ code: 'run_not_reviewable' });
    await execute(commands.cancelImportRunCommand, { runId });
    await f.drain();
    expect(
      await execute(commands.deleteImportSourceCommand, { sourceId }),
    ).toEqual({ previousSecretRef: next });
    expect(f.secrets.size()).toBe(2);
    const events = await f.query(
      "select type from domain_event where type like 'import.%' and actor_kind='person' order by xact_id,seq",
    );
    expect(events.map((e) => e.type)).toEqual([
      'import.profile_saved',
      'import.source_created',
      'import.profile_saved',
      'import.source_credentials_set',
      'import.source_credentials_set',
      'import.source_check_requested',
      'import.source_updated',
      'import.source_updated',
      'import.run_started',
      'import.run_status_changed',
      'import.source_deleted',
    ]);
    expect(
      await f.query(
        "select * from graphile_worker.jobs where task_identifier like 'import.%'",
      ),
    ).toEqual([]);
    await seedOrgs(f.migrator, { live: [ORG_A] });
    for (const attempt of [
      f.start,
      () => execute(commands.commitImportRunCommand, { runId }),
    ])
      await expect(attempt()).rejects.toMatchObject({
        code: 'org_not_in_evaluation',
      });
  },
);

dbTest(
  'all import commands enforce actor, role and time travel boundaries',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const member = { kind: 'person', id: PERSON_UNLINKED } as const;
    const operator = { kind: 'person', id: SYNTHETIC_OPERATOR } as const;
    await f.execute(
      commands.linkOrgPersonCommand,
      {
        orgPersonId: ORG_A_PEOPLE[3]?.id,
        personId: PERSON_UNLINKED,
        sharedFields: [],
      },
      { actor: operator },
    );
    const source = { sourceId: ORG_A };
    const decisions = [{ reviewItemId: ORG_A, value: true }];
    const cases: Record<string, unknown> = {
      'import.ensure_profile': { preset: 'generic' },
      'import.create_source': create,
      'import.update_source': source,
      'import.delete_source': source,
      'import.check_source': source,
      'import.set_source_secret': connection,
      'import.start_run': current,
      'import.cancel_run': testOptions,
      'import.commit_run': testOptions,
      'import.record_decisions': { ...testOptions, decisions },
      'import.reset_decisions': { ...testOptions, reviewItemIds: [ORG_A] },
      'import.record_mapping': { ...testOptions, items: [] },
      'import.wipe_for_run': testOptions,
      'import.commit_batch': {
        ...testOptions,
        writes: [
          commands.compileImportWriters([fakeWriter])('fake.map', {
            op: fakeWriter.op,
            key: null,
            input: { label: 'Synthetic' },
          }),
        ],
      },
      'import.record_progress': {
        ...testOptions,
        progress: { phase: 'fetching', done: 0 },
      },
      'import.mark_fetched': { ...source, ...testOptions },
      'import.set_run_status': { ...testOptions, to: 'mapping' },
      'import.record_source_check': { ...source, status: 'ok' },
    };
    for (const command of commands.importCommands) {
      expect(commands.commands).toContain(command);
      const input = cases[command.type];
      if (command.system.length) {
        await expect(
          f.execute(command, input),
          command.type,
        ).rejects.toBeInstanceOf(commands.CommandForbidden);
      } else {
        for (const actor of [member, systemActor('job.import.map')])
          await expect(
            f.execute(command, input, { actor }),
            command.type,
          ).rejects.toBeInstanceOf(commands.CommandForbidden);
        await expect(
          f.execute(command, input, { timeTravel: { instant: SYNTHETIC_NOW } }),
        ).rejects.toBeInstanceOf(commands.TimeTravelActiveError);
      }
    }
  },
);

dbTest(
  'cancelling an in-flight fetch aborts its signal and releases the snapshot',
  async ({ freshDb }) => {
    const started = Promise.withResolvers<AbortSignal>();
    const f = await fixture(freshDb, {
      attempt: (_n, ctx) => {
        started.resolve(ctx.signal);
        return new Promise<void>((resolve) => {
          ctx.signal.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        });
      },
    });
    await f.ready();
    const run = await f.start();
    const drain = f.drain();
    const signal = await started.promise;
    await f.execute(commands.cancelImportRunCommand, run);
    await drain;
    expect(signal.aborted).toBe(true);
    expect((await f.row('import_run'))?.finished_at).toBeTruthy();
    expect(await f.row('import_run')).toMatchObject({
      status: 'cancelled',
    });
    expect(f.objects.keys()).toEqual([]);
  },
);

dbTest(
  'a stale commit job cannot write during mapping even when all items have decisions',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.ready();
    const run = await f.start();
    await f.drain();
    const reviewItemId = (await f.row('import_review_item'))?.id;
    await f.execute(commands.recordImportDecisionsCommand, {
      ...run,
      decisions: [{ reviewItemId, value: true }],
    });
    expect(await f.row('import_run')).toMatchObject({ status: 'mapping' });
    // Dispatch a stale commit ahead of the legitimate remap on the same queue.
    const worker = await freshDb.worker();
    await worker.query(
      'select graphile_worker.add_job($1, $2::json, queue_name => $3, priority => -1::int2)',
      [
        'import.commit',
        JSON.stringify({
          orgId: ORG_A,
          requestId: uuidv7(clock),
          actor: f.ctx.actor,
          payload: run,
        }),
        'import.run.' + ORG_A,
      ],
    );
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
    });
    expect(await f.query('select id from external_ref')).toEqual([]);
    expect(
      await f.query(
        "select id from domain_event where actor_purpose in ('job.import.commit','import.commit')",
      ),
    ).toEqual([]);
    expect(
      await f.query(
        "select id from graphile_worker.jobs where task_identifier='import.commit'",
      ),
    ).toEqual([]);
  },
);

dbTest(
  'losing the source check commit acknowledgement preserves the single successful result',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { sourceId } = await f.ready();
    const check = vi.spyOn(f.connector, 'check');
    const lost = f.loseCommit(
      async () => (await f.row('import_source'))?.connection_status === 'ok',
    );
    await f.drain();
    expect(lost).toHaveBeenCalledOnce();
    expect(check).toHaveBeenCalledOnce();
    expect(await f.row('import_source')).toMatchObject({
      connection_status: 'ok',
    });
    expect(
      await f.query(
        "select payload from domain_event where type='import.source_checked'",
      ),
    ).toEqual([{ payload: { sourceId, status: 'ok' } }]);
    expect(f.logs.text()).not.toContain('import source check failed');
    expect(
      await f.query(
        "select id from graphile_worker.jobs where task_identifier='import.check_source'",
      ),
    ).toEqual([]);
  },
);

dbTest(
  'lost acknowledgement of the last map cannot fail the new mapping pass requested by an admin',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.ready();
    const run = await f.start();
    await f.drain();
    const reviewItemId = (await f.row('import_review_item'))?.id;
    const decide = (value: boolean) =>
      f.execute(commands.recordImportDecisionsCommand, {
        ...run,
        decisions: [{ reviewItemId, value }],
      });
    await decide(true);
    await f.lastAttempt('import.map');
    const lost = f.loseCommit(async () => {
      if ((await f.row('import_run'))?.status !== 'awaiting_review')
        return false;
      await decide(false);
      return true;
    });
    await f.drain();
    expect(lost).toHaveBeenCalledOnce();
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
      error_code: null,
    });
    expect(await f.query('select value from import_decision')).toEqual([
      { value: false },
    ]);
    expect(
      await f.query(
        "select id from domain_event where type='import.mapping_recorded'",
      ),
    ).toHaveLength(3);
    expect(
      await f.query(
        "select id from domain_event where type='import.run_status_changed' and payload->>'to'='failed'",
      ),
    ).toEqual([]);
    expect(
      await f.query(
        "select id from graphile_worker.jobs where task_identifier='import.map'",
      ),
    ).toEqual([]);
  },
);

dbTest(
  'the run lock rejects stale review and status writes from a previous mapping pass',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.ready();
    const run = await f.start();
    await f.drain();
    const reviewItemId = (await f.row('import_review_item'))?.id;
    await f.execute(commands.recordImportDecisionsCommand, {
      ...run,
      decisions: [{ reviewItemId, value: true }],
    });
    const [previous] = await f.query(
      "select progress->>'mappingId' as id from import_run",
    );
    expect(previous?.id).toBeTypeOf('string');
    await f.drain();
    await f.execute(commands.resetImportDecisionsCommand, {
      ...run,
      reviewItemIds: [reviewItemId],
    });
    const actor = systemActor('job.import.map');
    const stale = { ...run, mappingId: previous?.id };
    await expect(
      f.execute(
        commands.recordMappingCommand,
        { ...stale, items: [] },
        { actor, source: 'import' },
      ),
    ).rejects.toBeInstanceOf(commands.CommandNotFound);
    await expect(
      f.execute(
        commands.setImportRunStatusCommand,
        { ...stale, to: 'failed', errorCode: 'internal' },
        { actor, source: 'system' },
      ),
    ).rejects.toBeInstanceOf(commands.CommandNotFound);
    expect(await f.row('import_run')).toMatchObject({ status: 'mapping' });
    expect(await f.row('import_review_item')).toMatchObject({
      id: reviewItemId,
    });
    await f.drain();
    expect(await f.row('import_review_item')).toMatchObject({
      status: 'pending',
    });
  },
);

dbTest(
  'a failed first checkout retries from queued until the last fetch attempt',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.ready();
    await f.drain();
    const { runId } = await f.start();
    const checkout = vi.spyOn(f.jobPool, 'connect');
    checkout.mockRejectedValueOnce(new Error('Checkout unavailable'));
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({ status: 'queued' });
    expect(
      await f.query(
        "select attempts from graphile_worker.jobs where task_identifier='import.fetch'",
      ),
    ).toEqual([{ attempts: 1 }]);

    await f.lastAttempt('import.fetch');
    checkout.mockRejectedValueOnce(new Error('Checkout unavailable'));
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({
      status: 'failed',
      error_code: 'internal',
    });
    expect((await f.row('import_run'))?.finished_at).toBeTruthy();
    expect(
      await f.query(
        "select payload from domain_event where type='import.run_status_changed' order by xact_id,seq",
      ),
    ).toEqual([
      { payload: { runId, from: 'queued', to: 'fetching' } },
      {
        payload: {
          runId,
          from: 'fetching',
          to: 'failed',
          errorCode: 'internal',
        },
      },
    ]);
    expect(
      await f.query(
        "select id from graphile_worker.jobs where task_identifier='import.fetch'",
      ),
    ).toEqual([]);
    await f.start();
  },
);

dbTest(
  'an admin can cancel a queued run while the last fetch attempt records failure',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.ready();
    await f.drain();
    const run = await f.start();
    await f.lastAttempt('import.fetch');
    const connect = f.jobPool.connect;
    vi.spyOn(f.jobPool, 'connect')
      .mockRejectedValueOnce(new Error('Checkout unavailable'))
      .mockImplementationOnce(connect)
      .mockImplementationOnce(async () => {
        // The recovery read saw queued, but cancellation wins the run lock.
        await f.execute(commands.cancelImportRunCommand, run);
        return connect();
      });
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({
      status: 'cancelled',
      error_code: null,
    });
    expect(
      await f.query(
        "select payload from domain_event where type='import.run_status_changed'",
      ),
    ).toEqual([{ payload: { ...run, from: 'queued', to: 'cancelled' } }]);
    expect(
      await f.query(
        "select id from graphile_worker.jobs where task_identifier like 'import.%'",
      ),
    ).toEqual([]);
  },
);

dbTest(
  'the last commit attempt records its original error after repeated checkout failures',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, { empty: true });
    await f.ready();
    const run = await f.start();
    await f.drain();
    await f.execute(commands.commitImportRunCommand, run);
    await f.lastAttempt('import.commit');
    const connect = f.jobPool.connect;
    const unavailable = new Error('Recovery checkout unavailable');
    const checkout = vi
      .spyOn(f.jobPool, 'connect')
      .mockRejectedValueOnce(retry());
    for (let i = 0; i < 5; i++) checkout.mockRejectedValueOnce(unavailable);
    // The first read to get through is followed by a failed status write.
    checkout.mockImplementationOnce(connect).mockRejectedValueOnce(unavailable);
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({
      status: 'failed',
      error_code: 'timeout',
    });
    expect((await f.row('import_run'))?.finished_at).toBeTruthy();
    expect(
      await f.query(
        "select payload from domain_event where type='import.run_status_changed' and payload->>'to'='failed'",
      ),
    ).toEqual([
      {
        payload: {
          ...run,
          from: 'committing',
          to: 'failed',
          errorCode: 'timeout',
        },
      },
    ]);
    expect(
      await f.query(
        "select id from graphile_worker.jobs where task_identifier='import.commit'",
      ),
    ).toEqual([]);
    await f.start();
  },
);

dbTest(
  'a prolonged checkout outage exhausts one recovery deadline and releases the job',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, { empty: true });
    await f.ready();
    const run = await f.start();
    await f.drain();
    await f.execute(commands.commitImportRunCommand, run);
    await f.lastAttempt('import.commit');
    const checkout = vi.spyOn(f.jobPool, 'connect');
    const detail = canary('checkout');
    // A finite outage also makes an accidental unbounded retry fail this test.
    for (let i = 0; i < 20; i++)
      checkout.mockRejectedValueOnce(new Error(detail));
    await f.drain();
    // Initial checkout plus recovery at 0, 100, 300, 700, 1500, …, 9500 ms.
    expect(checkout).toHaveBeenCalledTimes(14);
    expect(await f.row('import_run')).toMatchObject({
      status: 'committing',
      finished_at: null,
      error_code: null,
    });
    const jobs = await f.query(
      "select attempts,max_attempts,locked_at,last_error from graphile_worker.jobs where task_identifier='import.commit'",
    );
    expectNoCanaries([jobs, f.logs.text()], [detail]);
    expect(jobs).toEqual([
      {
        attempts: 3,
        max_attempts: 3,
        locked_at: null,
        last_error: 'job failed',
      },
    ]);
  },
);

dbTest(
  'retry restarts fetching and 1,000 progress reports coalesce in one clock second',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, {
      empty: true,
      attempt: async (n, ctx) => {
        if (n === 1) throw retry();
        for (let done = 1; done <= 1000; done++)
          ctx.progress({ phase: 'synthetic', done });
        await ctx.sleep(1000);
        ctx.progress({ phase: 'synthetic', done: 1001 });
      },
    });
    await f.ready();
    await f.start(true);
    await f.drain();
    expect(
      await f.query(
        "select attempts,max_attempts from graphile_worker.jobs where task_identifier='import.fetch'",
      ),
    ).toEqual([{ attempts: 1, max_attempts: 3 }]);
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({ status: 'committed' });
    // Publishing the upload is a separate audited write that retains the
    // last progress report. Verify both reports and that publication.
    expect(
      await f.query(`
        select (new_row->'progress'->>'done')::int as done,
          new_row->'uploads' is distinct from old_row->'uploads' as published
        from audit_log
        where table_name='import_run' and new_row->'progress'->>'sourceId' is not null
        order by xact_id, xact_seq`),
    ).toEqual([
      { done: 1, published: false },
      { done: 1001, published: false },
      { done: 1001, published: true },
    ]);
    expect(f.http).toHaveBeenCalledWith({
      timeoutMs: 120000,
      connectTimeoutMs: 10000,
      maxResponseBytes: 33554432,
      maxRedirects: 5,
      userAgent: 'Tactus-Importer/0.0.0 (+https://jointactus.com)',
    });
  },
);

dbTest(
  'invariant NEW-51b-1 and 10: credentials stay out of storage, jobs, diagnostics and run errors',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, {
      attempt: () => Promise.reject(new Error(password)),
    });
    await f.ready();
    await f.start();
    const queued = await f.query('select * from graphile_worker._private_jobs');
    expect(queued.length).toBeGreaterThan(0);
    await f.drain();
    expect((await f.row('import_run'))?.finished_at).toBeTruthy();
    expect(await f.row('import_run')).toMatchObject({
      status: 'failed',
      error_code: 'internal',
    });
    expect(f.logs.records().length).toBeGreaterThan(0);
    const rows = [];
    for (const table of [
      'import_profile',
      'import_source',
      'import_run',
      'import_review_item',
      'import_review_cluster',
      'import_decision',
      'audit_log',
      'domain_event',
      'graphile_worker.jobs',
      'graphile_worker._private_jobs',
    ])
      rows.push(await f.query('select * from ' + table));
    expectNoCanaries([queued, rows, f.logs.text()], [password]);
  },
);

dbTest(
  'nonretryable failures retain a snapshot only until the next fetch',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, {
      attempt: (n) =>
        n === 1
          ? Promise.reject(new ImportError('too_large'))
          : Promise.resolve(),
    });
    const { sourceId } = await f.ready();
    const { runId } = await f.start();
    const prefix = 'orgs/' + ORG_A + '/imports/' + runId + '/' + sourceId + '/';
    await f.objects.put(prefix + 'old.gz', new Uint8Array([1]));
    await f.drain();
    expect((await f.row('import_run'))?.finished_at).toBeTruthy();
    expect(await f.row('import_run')).toMatchObject({
      status: 'failed',
      error_code: 'too_large',
    });
    expect(f.objects.keys()).toHaveLength(1);
    await f.start();
    await f.drain();
    expect(f.objects.keys().some((k) => k.startsWith(prefix))).toBe(false);
  },
);

test('the API and import worker share every review schema, task and cross-item rule', () => {
  const registration = defaultImportRegistration();
  const api = importSchemaRegistry(registration);
  const worker = createImportRegistry({
    stages: importMapping.stages,
    flags: registration.flags,
  });
  expect(registration.stages.flatMap((stage) => stage.kinds)).toEqual(
    importMapping.stages.flatMap((stage) => stage.kinds),
  );
  expect(api.tasks).toEqual(worker.tasks);
  expect(api.decisions).toEqual(worker.decisions);
  expect(api.valueSets).toEqual(worker.valueSets);
});

test('import jobs depend on the reader alone', async () => {
  const jobs = new URL('./jobs/', import.meta.url);
  for (const name of await readdir(jobs, { recursive: true })) {
    if (name.endsWith('.ts'))
      expect(await readFile(new URL(name, jobs), 'utf8')).not.toMatch(
        /SecretWriter|secretWriterFromEnv/,
      );
  }
});

test('the worker only forwards stable guard and secret error codes', () => {
  const errors: Record<GuardErrorCode, string> = {
    blocked_scheme: 'blocked_address',
    blocked_host: 'blocked_address',
    blocked_address: 'blocked_address',
    credentials_in_url: 'blocked_address',
    invalid_url: 'blocked_address',
    dns_failure: 'unreachable',
    connect_failed: 'unreachable',
    timeout: 'timeout',
    response_too_large: 'too_large',
    too_many_redirects: 'unexpected_response',
    redirect_not_allowed: 'unexpected_response',
    unsupported_body: 'unexpected_response',
  };
  for (const [code, expected] of Object.entries(errors)) {
    const guard = new GuardError(
      'request failed: timed out',
      code as GuardErrorCode,
      { origin: undefined, hop: 0 },
      undefined,
    );
    expect(failure(guard)).toMatchObject({
      code: expected,
      retryable: ['unreachable', 'timeout'].includes(expected),
    });
  }
  expect(failure(new SecretStoreError('not_found')).code).toBe(
    'credentials_missing',
  );
  expect(failure(new SecretStoreError('backend')).code).toBe('internal');
});

dbTest(
  'Monday enablement is checked at create, start and fetch',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.execute(commands.ensureImportProfileCommand, { preset: 'generic' });
    const input = { ...create, connector: 'monday' };
    await expect(
      f.execute(commands.createImportSourceCommand, input),
    ).rejects.toMatchObject({ code: 'connector_disabled' });
    f.flags(true);
    const { sourceId } = await f.execute(
      commands.createImportSourceCommand,
      input,
    );
    await f.execute(commands.setImportSourceSecretCommand, {
      sourceId,
      secretRef: await f.credential(sourceId),
    });
    f.flags(false);
    await expect(f.start()).rejects.toMatchObject({
      code: 'connector_disabled',
    });
    f.flags(true);
    await f.start();
    f.flags(false);
    await f.drain();
    expect((await f.row('import_run'))?.finished_at).toBeTruthy();
    expect(await f.row('import_run')).toMatchObject({
      status: 'failed',
      error_code: 'connector_disabled',
    });
    expect(f.http).not.toHaveBeenCalled();
  },
);

dbTest(
  'foreign jobs and decisions cannot load the other tenant',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { sourceId } = await f.ready();
    const worker = await freshDb.worker();
    await worker.query('select graphile_worker.add_job($1,$2::json)', [
      'import.check_source',
      JSON.stringify({
        orgId: ORG_B,
        requestId: uuidv7(clock),
        actor: f.ctx.actor,
        payload: { sourceId },
      }),
    ]);
    await f.drain();
    expect(f.http).toHaveBeenCalledTimes(1);
    const { runId } = await f.start();
    const other = {
      orgId: ORG_B,
      actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
    } as const;
    await f.execute(
      commands.ensureImportProfileCommand,
      { preset: 'generic' },
      other,
    );
    const foreign = await f.execute(
      commands.createImportSourceCommand,
      create,
      other,
    );
    const ref = await f.secrets.writer.put({
      orgId: ORG_B,
      name: 'import-' + foreign.sourceId,
      value: JSON.stringify({ password }),
    });
    await f.execute(
      commands.setImportSourceSecretCommand,
      { sourceId: foreign.sourceId, secretRef: ref },
      other,
    );
    await f.execute(commands.startImportRunCommand, current, other);
    await f.drain();
    const foreignItem = await asTenant(
      f.migrator,
      ORG_B,
      async () =>
        (
          await f.migrator.query<{ id: string }>(
            'select id from import_review_item where org_id=$1',
            [ORG_B],
          )
        ).rows[0],
    );
    expect(foreignItem).toBeDefined();
    await expect(
      f.execute(commands.recordImportDecisionsCommand, {
        runId,
        decisions: [{ reviewItemId: foreignItem?.id, value: true }],
      }),
    ).rejects.toBeInstanceOf(commands.CommandNotFound);
    await expect(
      f.execute(commands.resetImportDecisionsCommand, {
        runId,
        reviewItemIds: [foreignItem?.id],
      }),
    ).rejects.toBeInstanceOf(commands.CommandNotFound);

    await expect(
      f.execute(
        commands.deleteImportSourceCommand,
        { sourceId },
        { orgId: ORG_B, actor: { kind: 'person', id: SYNTHETIC_OPERATOR } },
      ),
    ).rejects.toBeInstanceOf(commands.CommandNotFound);
  },
);

for (const timing of ['during first fetch', 'during secret read'] as const) {
  dbTest('fetch follows credential rotation ' + timing, async ({ freshDb }) => {
    const f = await fixture(freshDb, {
      attempt: async () => {
        if (timing === 'during first fetch') await rotate();
      },
    });
    f.flags(true);
    await f.ready();
    const { sourceId } = await f.execute(commands.createImportSourceCommand, {
      ...create,
      connector: 'monday',
    });
    const secretRef = await f.credential(sourceId);
    await f.execute(commands.setImportSourceSecretCommand, {
      sourceId,
      secretRef,
    });
    // Finish the initial connection checks before observing fetch reads.
    await f.drain();
    const replacement = await f.credential(sourceId);
    async function rotate() {
      await f.execute(commands.setImportSourceSecretCommand, {
        sourceId,
        secretRef: replacement,
      });
      await f.secrets.writer.destroy(secretRef);
    }
    const get = f.secrets.reader.get.bind(f.secrets.reader);
    const reads = vi
      .spyOn(f.secrets.reader, 'get')
      .mockImplementation(async (ref) => {
        if (timing === 'during secret read' && ref === secretRef)
          await rotate();
        return get(ref);
      });
    await f.start();
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
    });
    expect(reads).toHaveBeenCalledWith(replacement);
    if (timing === 'during first fetch')
      expect(reads).not.toHaveBeenCalledWith(secretRef);
  });
}

dbTest(
  'retries restart only the interrupted source in connector order',
  async ({ freshDb }) => {
    const calls: string[] = [];
    let attempts = 0;
    const f = await fixture(freshDb, {
      attempt: () => {
        calls.push('choirgenius');
        return Promise.resolve();
      },
      mondayFetch: () => {
        calls.push('monday');
        return ++attempts === 1 ? Promise.reject(retry()) : Promise.resolve();
      },
    });
    f.flags(true);
    await f.ready();
    const { sourceId } = await f.execute(commands.createImportSourceCommand, {
      ...create,
      connector: 'monday',
    });
    await f.execute(commands.setImportSourceSecretCommand, {
      sourceId,
      secretRef: await f.credential(sourceId),
    });
    await f.start();
    await f.drain();
    await f.drain();
    expect(calls).toEqual(['choirgenius', 'monday', 'monday']);
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
    });
  },
);

test('the job deadline aborts virtual sleep at 30 minutes', async () => {
  const deadline = new Deadline(clock);
  try {
    await deadline.sleep(1000);
    expect(deadline.clock.now().epochMilliseconds).toBe(
      clock.now().epochMilliseconds + 1000,
    );
    await expect(deadline.sleep(1799000)).rejects.toMatchObject({
      code: 'timeout',
      retryable: true,
    });
    expect(deadline.signal.aborted).toBe(true);
  } finally {
    deadline.close();
  }
});

for (const step of ['progress', 'mark_fetched'] as const) {
  dbTest(
    'deadline releases the queue while a row lock blocks ' +
      step +
      ' and prevents a late write',
    async ({ freshDb }) => {
      const entered = Promise.withResolvers<() => Promise<void>>();
      const resume = Promise.withResolvers<undefined>();
      const f = await fixture(freshDb, {
        attempt: (_n, ctx) => {
          entered.resolve(() => ctx.sleep(30 * 60 * 1000));
          return resume.promise;
        },
      });
      const { sourceId } = await f.ready();
      await f.drain();
      const { runId } = await f.start();
      const locker = await freshDb.app();
      const drain = f.drain();
      try {
        const expire = await entered.promise;
        await asTenant(locker, ORG_A, async () => {
          if (step === 'progress') {
            await locker.query(
              'select id from import_run where org_id=$1 and id=$2 for update',
              [ORG_A, runId],
            );
          } else {
            await locker.query(
              'select id from import_source where org_id=$1 and id=$2 for update',
              [ORG_A, sourceId],
            );
          }
          resume.resolve(undefined);
          await expect
            .poll(
              async () =>
                (
                  await locker.query(
                    'select 1 from pg_locks where not granted and pg_backend_pid()=any(pg_blocking_pids(pid))',
                  )
                ).rowCount,
              { timeout: 5000 },
            )
            .toBe(1);
          await expect(expire()).rejects.toMatchObject({ code: 'timeout' });
          await drain;
        });
        // Take the run lock after the blocked statement resumes. Its discarded
        // connection cannot now advance the old job or publish an upload.
        await asTenant(locker, ORG_A, () =>
          locker.query(
            'select id from import_run where org_id=$1 and id=$2 for update',
            [ORG_A, runId],
          ),
        );
        const row = await f.row('import_run');
        expect(row).toMatchObject({ status: 'fetching' });
        expect(row?.uploads).toEqual({});
        if (step === 'progress')
          expect(row?.progress).toEqual({ phase: 'fetching', done: 0 });
        expect((await f.row('import_source'))?.last_fetched_at).toBeNull();
        expect(
          await f.query(
            "select id from domain_event where type='import.source_fetched'",
          ),
        ).toEqual([]);
        await f.drain();
        expect(await f.row('import_run')).toMatchObject({
          status: 'awaiting_review',
        });
        expect(
          await f.query(
            "select id from domain_event where type='import.source_fetched'",
          ),
        ).toHaveLength(1);
      } finally {
        resume.resolve(undefined);
        await drain;
      }
    },
  );
}

dbTest(
  'starting and immediately cancelling the next run still retires a failed snapshot',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, {
      attempt: (n) =>
        n === 1
          ? Promise.reject(new ImportError('too_large'))
          : Promise.resolve(),
    });
    const { sourceId } = await f.ready();
    const first = await f.start();
    const key =
      'orgs/' +
      ORG_A +
      '/imports/' +
      first.runId +
      '/' +
      sourceId +
      '/partial.gz';
    await f.objects.put(key, new Uint8Array([1]));
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({ status: 'failed' });
    expect(f.objects.keys()).toEqual([key]);
    const cancelled = await f.start();
    await f.execute(commands.cancelImportRunCommand, cancelled);
    await f.drain();
    expect(f.objects.keys()).toEqual([]);
    const later = await f.start();
    await f.drain();
    expect(f.objects.keys()).toHaveLength(2);
    expect(f.objects.keys().every((k) => k.includes(later.runId))).toBe(true);
  },
);

dbTest(
  'mixed-case tenant UUIDs share one queue and map and cancel the same snapshot',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.ready();
    const uppercase = { orgId: ORG_A.toUpperCase() };
    const run = await f.execute(
      commands.startImportRunCommand,
      current,
      uppercase,
    );
    const queues = () =>
      f.query(
        "select queue_name from graphile_worker.jobs where task_identifier in ('import.fetch','import.cleanup')",
      );
    expect(await queues()).toEqual([{ queue_name: 'import.run.' + ORG_A }]);
    await f.drain();
    expect(await f.row('import_run')).toMatchObject({
      status: 'awaiting_review',
    });
    expect(f.objects.keys()).toHaveLength(2);
    await f.execute(
      commands.cancelImportRunCommand,
      { runId: run.runId.toUpperCase() },
      uppercase,
    );
    expect(await queues()).toEqual([{ queue_name: 'import.run.' + ORG_A }]);
    await f.drain();
    expect(f.objects.keys()).toEqual([]);
    expect(await queues()).toEqual([]);
  },
);

dbTest(
  'a stalled upload cannot hold the queue or overwrite its retry after the deadline',
  async ({ freshDb }) => {
    const gate = Promise.withResolvers<undefined>();
    const entered = Promise.withResolvers<string>();
    const late = Promise.withResolvers<undefined>();
    const expire = Promise.withResolvers<() => Promise<void>>();
    const f = await fixture(freshDb, {
      attempt: (_n, ctx) => {
        expire.resolve(() => ctx.sleep(30 * 60 * 1000));
        return Promise.resolve(undefined);
      },
    });
    const put = f.objects.put.bind(f.objects);
    // Simulate a backend that has already consumed the gzip member and
    // acknowledges it only after a retry has published a new snapshot.
    vi.spyOn(f.objects, 'put').mockImplementationOnce(
      async (key, body, options) => {
        const chunks: Uint8Array[] = [];
        if (body instanceof Uint8Array) chunks.push(body);
        else for await (const chunk of body) chunks.push(chunk);
        entered.resolve(key);
        await gate.promise;
        const result = await put(key, Buffer.concat(chunks), options);
        late.resolve(undefined);
        return result;
      },
    );
    await f.ready();
    const run = await f.start();
    const drain = f.drain();
    try {
      const staleKey = await entered.promise;
      const timeout = await expire.promise;
      await expect(timeout()).rejects.toMatchObject({ code: 'timeout' });
      await drain;
      expect(await f.row('import_run')).toMatchObject({ status: 'fetching' });
      await f.drain();
      expect(await f.row('import_run')).toMatchObject({
        status: 'awaiting_review',
      });
      const keys = f.objects.keys();
      expect(keys).not.toContain(staleKey);
      gate.resolve(undefined);
      await late.promise;
      await vi.waitFor(() => {
        expect(f.objects.keys()).toEqual(keys);
      });
      await f.execute(commands.cancelImportRunCommand, run);
      await f.drain();
      expect(f.objects.keys()).toEqual([]);
    } finally {
      gate.resolve(undefined);
      await drain;
    }
  },
);

dbTest(
  'an upload completed after cancellation and prefix cleanup retries a failed key deletion',
  async ({ freshDb }) => {
    const gate = Promise.withResolvers<undefined>();
    const consumed = Promise.withResolvers<string>();
    const f = await fixture(freshDb);
    const put = f.objects.put.bind(f.objects);
    vi.spyOn(f.objects, 'put').mockImplementationOnce(
      async (key, body, options) => {
        const chunks: Uint8Array[] = [];
        if (body instanceof Uint8Array) chunks.push(body);
        else for await (const chunk of body) chunks.push(chunk);
        consumed.resolve(key);
        await gate.promise;
        return put(key, Buffer.concat(chunks), options);
      },
    );
    await f.ready();
    const run = await f.start();
    const drain = f.drain();
    try {
      const key = await consumed.promise;
      await f.execute(commands.cancelImportRunCommand, run);
      await drain;
      expect(f.objects.keys()).toEqual([]);
      const remove = vi
        .spyOn(f.objects, 'delete')
        .mockRejectedValueOnce(new Error('Transient deletion failure'));
      gate.resolve(undefined);
      await vi.waitFor(() => {
        expect(remove.mock.calls).toEqual([[key], [key]]);
        expect(f.objects.keys()).toEqual([]);
      });
    } finally {
      gate.resolve(undefined);
      await drain;
    }
  },
);

dbTest(
  'cancellation drains cleanup before a blocked storage consumer resumes',
  async ({ freshDb }) => {
    const gate = Promise.withResolvers<undefined>();
    const entered = Promise.withResolvers<undefined>();
    const settled = Promise.withResolvers<undefined>();
    const f = await fixture(freshDb);
    const put = f.objects.put.bind(f.objects);
    vi.spyOn(f.objects, 'put').mockImplementationOnce(
      async (key, body, options) => {
        entered.resolve(undefined);
        await gate.promise;
        try {
          return await put(key, body, options);
        } finally {
          settled.resolve(undefined);
        }
      },
    );
    await f.ready();
    const run = await f.start();
    const drain = f.drain();
    try {
      await entered.promise;
      await f.execute(commands.cancelImportRunCommand, run);
      await drain;
      expect(await f.row('import_run')).toMatchObject({ status: 'cancelled' });
      expect(f.objects.keys()).toEqual([]);
    } finally {
      gate.resolve(undefined);
      await drain;
    }
    await settled.promise;
    await vi.waitFor(() => {
      expect(f.objects.keys()).toEqual([]);
    });
  },
);
