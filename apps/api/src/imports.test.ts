import { z } from 'zod';
import type { components } from '@tactus/api-client';
import { createJobRunner } from '@tactus/commands/jobs';
import { schema, uuidv7 } from '@tactus/db';
import {
  ChoirGeniusConfig,
  ChoirGeniusCredentials,
  ImportCredentials,
  MondayConfig,
} from '@tactus/domain';
import { identityStage } from '@tactus/import';
import {
  defaultImportRegistration,
  importFlagsFromEnv,
} from '@tactus/import/api';
import { createImportWorker } from '@tactus/import/jobs';
import {
  fakeCg,
  fakeJobConnector,
  fakeJobStage,
  fakeWriter,
  renderChoirGeniusSchedule,
} from '@tactus/import/testing';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { createMemorySecrets } from '@tactus/secrets/testing';
import { generateOrg } from '@tactus/synthetic';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_B,
  seedOrgs,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  syntheticPerson,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { runOnce } from 'graphile-worker';
import type { Pool, PoolClient } from 'pg';
import { afterEach, expect, expectTypeOf, test, vi } from 'vitest';
import { importSourceBody, REQUEST_BUILDERS } from './cross-tenant/requests.ts';
import { setup, setupWithDb, VALID_ID } from './fixtures/app.ts';
import { hostedFixture } from './fixtures/hosted-imports.ts';
import { ADMIN, MEMBER, orgRequest, seedOrgLogins } from './fixtures/org.ts';
import { createWorkerImports } from './jobs/imports.ts';
import {
  AS_OF_HEADER,
  openApiDocument,
  ORG_PATH_PREFIX,
  specOperations,
} from './openapi.ts';
import { ProblemSchema, problemTypeUri } from './problems.ts';
import * as importReads from './routes/import-reads.ts';

const profile = { preset: 'generic' };
const initial = { mode: 'initial', autoCommit: false };
const replay = {
  mode: 'replay',
  autoCommit: true,
  wipe: true,
  confirmSlug: 'org-a',
};
const password = canary('import-password');
const token = canary('import-token');
const credentials = { username: canary('import-user'), password };
const prefix = ORG_PATH_PREFIX + 'imports/';
const at = '2021-01-01T00:00:00Z';
const synthetic = {
  id: '1',
  name: 'Synthetic Person',
  email: 'synthetic@example.test',
};
const imports = {
  connectors: [
    {
      ...fakeJobConnector({
        password,
        data: { people: [synthetic], things: [{ id: '1', label: 'Example' }] },
      }),
      configSchema: ChoirGeniusConfig,
      credentialsSchema: ChoirGeniusCredentials,
    },
  ],
  stages: [fakeJobStage],
  flags: importFlagsFromEnv({}),
};

afterEach(() => {
  vi.useRealTimers();
});

async function fixture(
  freshDb: FreshDb,
  registration = defaultImportRegistration(),
  secrets = createMemorySecrets(),
) {
  const db = await seedOrgLogins(freshDb);
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  const errors: unknown[] = [];
  const refs: string[] = [];
  type StorageHook = (ref: string) => unknown;
  let afterPut: StorageHook | undefined;
  const put = secrets.writer.put.bind(secrets.writer);
  const store = vi
    .spyOn(secrets.writer, 'put')
    .mockImplementation(async (input) => {
      const ref = await put(input);
      refs.push(ref);
      const hook = afterPut;
      afterPut = undefined;
      await hook?.(ref);
      return ref;
    });
  const f = setupWithDb(freshDb, undefined, undefined, {
    secretWriter: secrets.writer,
    imports: registration,
    captureRequests: true,
    errorReporter: {
      capture: (error) => {
        errors.push(error);
      },
    },
  });
  const admin = await orgRequest(f.app, { personId: ADMIN, orgId: ORG_A });
  const sql = drizzle({ client: db });
  const tenant = <T>(fn: () => Promise<T>) => asTenant(db, ORG_A, fn);

  async function send<T = unknown>(
    path: string,
    method = 'GET',
    body?: unknown,
    status = 200,
  ): Promise<T> {
    const response = await admin('imports/' + path, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    });
    const text = await response.text();
    expectNoCanaries(
      [text, [...response.headers], f.logs.text(), errors],
      [password, credentials.username, token, ...refs],
    );
    expect(response.status, method + ' ' + path).toBe(status);
    return (text ? JSON.parse(text) : null) as T;
  }

  async function createSource(
    config: z.input<typeof ChoirGeniusConfig> = importSourceBody.config,
  ) {
    await send('profile', 'PUT', profile);
    const { id } = await send<{ id: string }>(
      'sources',
      'POST',
      { ...importSourceBody, config },
      201,
    );
    return id;
  }

  const save = (sourceId: string, status = 204) =>
    send('sources/' + sourceId + '/credentials', 'PUT', credentials, status);
  async function attachedRef(id: string) {
    const source = schema.importSource;
    const [row] = await tenant(() =>
      sql
        .select({ ref: source.secretRef })
        .from(source)
        .where(and(eq(source.orgId, ORG_A), eq(source.id, id))),
    );
    return row?.ref;
  }
  const start = () => send<{ id: string }>('runs', 'POST', initial, 201);
  return {
    ...f,
    db,
    sql,
    tenant,
    secrets,
    store,
    refs,
    errors,
    admin,
    send,
    createSource,
    save,
    attachedRef,
    afterNextPut: (hook: StorageHook) => {
      afterPut = hook;
    },
    start,
  };
}

test('production and fixture contracts expose only their registered review kinds and write-only credentials', () => {
  const doc = openApiDocument(setup().app);
  expect(JSON.stringify(doc)).not.toMatch(/fake\.|secret[Rr]ef|secret_ref/);
  const kinds = defaultImportRegistration().stages.flatMap((s) => s.kinds);
  expect(kinds.map((k) => k.kind)).toEqual(
    expect.arrayContaining([
      'identity.unmatched',
      'structure.season',
      'taxonomy.monday_flag',
      'schedule.event_type',
      'schedule.production',
      'schedule.weight_rules',
      'rosters.status_label',
      'rosters.partial_override',
      'rsvp.values',
      'attendance.unresolved_row',
      'attendance.values',
      'auditions.result_label',
      'auditions.group_season',
      'auditions.custom_fields',
    ]),
  );
  for (const key of ['ImportReviewProposal', 'ImportDecisionValue']) {
    const included = kinds.filter(
      (k) => key === 'ImportReviewProposal' || !k.readOnly,
    );
    const mapping = Object.fromEntries(
      included.map(({ kind }) => [
        kind,
        '#/components/schemas/' + key + '.' + kind,
      ]),
    );
    const union = doc.components?.schemas?.[key];
    expect(union).toHaveProperty('discriminator', {
      propertyName: 'kind',
      mapping,
    });
    expect(union).toHaveProperty(
      'oneOf',
      Object.values(mapping).map(($ref) => ({ $ref })),
    );
  }
  type EmailPreview = { kind: 'people.emails' };
  type Review = components['schemas']['ReviewItem'];
  type Decision = components['schemas']['ImportDecisionValue'];
  expectTypeOf<
    Exclude<Review['proposal']['kind'], Decision['kind']>
  >().toEqualTypeOf<
    'people.emails' | 'schedule.unplaced_events' | 'attendance.skipped'
  >();
  expectTypeOf<Review['defaultValue']['kind']>().toEqualTypeOf<
    Review['proposal']['kind']
  >();
  expectTypeOf<
    Extract<components['schemas']['ReviewItem']['defaultValue'], EmailPreview>
  >().toEqualTypeOf<{ kind: 'people.emails'; value: 'first' }>();
  const route = doc.paths?.[prefix + 'sources/{sourceId}/credentials']?.put;
  const secret = { writeOnly: true, format: 'password' };
  expect(route?.requestBody).toMatchObject({
    content: {
      'application/json': {
        schema: {
          anyOf: [
            {
              properties: {
                username: secret,
                password: secret,
                expectedBaseUrl: { type: 'string', writeOnly: true },
              },
              required: ['username', 'password'],
            },
            { properties: { token: secret } },
          ],
        },
      },
    },
  });
});

dbTest(
  'all 18 import operations enforce sessions, live admin grants and time travel',
  async ({ freshDb }) => {
    const { app, admin, store, send, createSource, save, start } =
      await fixture(freshDb);
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const sourceId = await createSource();
    await save(sourceId);
    const { id: runId } = await start();
    const routes = [...specOperations(openApiDocument(app))].filter(
      ({ path }) => path.startsWith(prefix),
    );
    expect(routes).toHaveLength(18);
    for (const { method, path, op } of routes) {
      expect(op.tags).toEqual(['imports']);
      const url = path
        .slice(ORG_PATH_PREFIX.length)
        .replace('{sourceId}', sourceId)
        .replace('{runId}', runId);
      const body = REQUEST_BUILDERS[op.operationId ?? '']?.(
        () => VALID_ID,
      ).body;
      const init = {
        method: method.toUpperCase(),
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'same-origin',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      };
      const anonymous = await app.request(
        '/api/v1/orgs/' + ORG_A + '/' + url,
        init,
      );
      expect(anonymous.status, op.operationId).toBe(401);
      const denied = await member(url, init);
      expect(denied.status, op.operationId).toBe(403);
      expect(await denied.json()).toMatchObject({
        type: problemTypeUri('forbidden'),
        detail: 'You do not have permission to do this.',
      });
      const past = await admin(url, {
        ...init,
        headers: { ...init.headers, [AS_OF_HEADER]: at },
      });
      if (method === 'get') expect(past.status, op.operationId).toBe(200);
      else {
        expect(past.status, op.operationId).toBe(409);
        expect(await past.json()).toMatchObject({
          type: problemTypeUri('time-travel-read-only'),
        });
      }
    }
    expect(store).toHaveBeenCalledTimes(1);
    expect(await send('runs/' + runId)).toMatchObject({ status: 'queued' });
  },
);

function queueDrainer(
  freshDb: FreshDb,
  { db, pool, clock, logger }: Awaited<ReturnType<typeof fixture>>,
  handlers: ReturnType<typeof createImportWorker>,
) {
  const workerPool = freshDb.workerPool();
  const runner = createJobRunner({
    pool,
    clock,
    log: logger,
    taskHandlers: handlers,
    cronHandlers: [],
  });
  return async () => {
    for (let step = 0; step < 8; step++) {
      await db.query(
        "update graphile_worker._private_jobs set run_at=now()-interval '1 second'",
      );
      await runOnce({
        ...runner.options,
        pgPool: workerPool,
        noHandleSignals: true,
      });
      if (
        !(
          await db.query(
            "select 1 from graphile_worker.jobs where task_identifier like 'import.%'",
          )
        ).rows.length
      )
        return;
    }
    throw new Error('Import queue did not drain');
  };
}

dbTest(
  'the default worker previews the full CG mapping and the API validates read-only counts and season edits',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const schedule = renderChoirGeniusSchedule(
      generateOrg({ seed: 'cg-only', shape: 'tiny' }),
    );
    const cg = fakeCg({ ...credentials, schedule });
    const handlers = createWorkerImports(
      {
        pool: f.pool,
        clock: f.clock,
        logger: f.logger,
        objects: createMemoryObjectStore(),
        secrets: f.secrets.reader,
        http: () => cg.ctx.http,
      },
      importFlagsFromEnv({}),
    );
    const drain = queueDrainer(freshDb, f, handlers);
    const sourceId = await f.createSource(cg.ctx.config);
    await f.save(sourceId);
    const run = 'runs/' + (await f.start()).id;
    await drain();
    const preview = await f.send<components['schemas']['ImportRun']>(run);
    expect(preview.status).toBe('awaiting_review');
    expect(preview.counts.planned?.org_person).toBeGreaterThan(0);
    expect(preview.counts.planned?.ensemble).toBe(1);
    for (const entity of [
      'event_type',
      'production',
      'event',
      'attendance',
      'rsvp',
    ])
      expect(preview.counts.planned?.[entity], entity).toBeGreaterThan(0);
    expect(preview.counts.dropped?.['choirgenius.role']).toBeGreaterThan(0);
    const decisions = run + '/decisions';
    const byKind = async (
      kind: components['schemas']['ReviewItem']['kind'],
    ) => {
      const { items } = await f.send<{
        items: components['schemas']['ReviewItem'][];
      }>(run + '/review-items?kind=' + kind);
      return items;
    };
    for (const kind of [
      'schedule.unplaced_events',
      'attendance.skipped',
    ] as const) {
      const [summary] = await byKind(kind);
      if (!summary) throw new Error('Missing synthetic summary');
      expect(summary).toMatchObject({
        blocking: false,
        status: 'defaulted',
        proposal: { kind },
        defaultValue: { kind },
      });
      expect(
        await f.send(
          decisions,
          'POST',
          {
            decisions: [
              { reviewItemId: summary.id, value: summary.defaultValue },
            ],
          },
          422,
        ),
      ).toMatchObject({ code: 'invalid_value', details: { index: 0 } });
    }
    const kind = 'structure.season';
    const seasons = run + '/review-items?kind=' + kind;
    const page = await f.send<{ items: components['schemas']['ReviewItem'][] }>(
      seasons,
    );
    const [first, second] = page.items;
    if (first?.defaultValue.kind !== kind || second?.defaultValue.kind !== kind)
      throw new Error('Missing synthetic seasons');
    const earlier = first.defaultValue.value;
    const later = second.defaultValue.value;
    const change = {
      reviewItemId: first.id,
      value: { kind, value: { ...earlier, name: later.name } },
    };
    expect(
      await f.send(decisions, 'POST', { decisions: [change] }, 422),
    ).toMatchObject({ code: 'invalid_value', details: { index: 0 } });
    expect(await f.send(seasons)).toEqual(page);
    const [production] = await byKind('schedule.production');
    if (
      production?.defaultValue.kind !== 'schedule.production' ||
      production.proposal.kind !== 'schedule.production'
    )
      throw new Error('Missing synthetic production');
    const proposal = production.proposal.value;
    expect(proposal.source).toBe('choirgenius');
    expect(proposal.season).toBeTypeOf('string');
    const firstEvent = proposal.events?.[0];
    expect(z.iso.date().safeParse(firstEvent?.date).success).toBe(true);
    expect(firstEvent?.title).toBeTypeOf('string');
    expect(firstEvent?.type).toBeTypeOf('string');
    expect(firstEvent?.weight).toMatch(/^\d+\.\d{2}$/u);
    const exclude = {
      reviewItemId: production.id,
      value: {
        kind: 'schedule.production',
        value: { ...production.defaultValue.value, include: false },
      } satisfies components['schemas']['ImportDecisionValue'],
    };
    // Neither rename is valid in isolation. The swap is valid as a batch.
    await f.send(
      decisions,
      'POST',
      {
        decisions: [
          change,
          {
            reviewItemId: second.id,
            value: { kind, value: { ...later, name: earlier.name } },
          },
          exclude,
        ],
      },
      202,
    );
    await drain();
    const remapped = await f.send<components['schemas']['ImportRun']>(run);
    expect(remapped.status).toBe('awaiting_review');
    expect(remapped.counts.planned?.production ?? 0).toBe(
      (preview.counts.planned?.production ?? 0) - 1,
    );
    expect(
      (await byKind('schedule.production')).find((r) => r.id === production.id),
    ).toMatchObject({
      proposal: { value: { events: [] } },
      decidedValue: exclude.value,
    });
    expect(await f.send(seasons + '&status=decided')).toMatchObject({
      items: [
        { decidedValue: change.value },
        { decidedValue: { kind, value: { name: earlier.name } } },
      ],
    });
  },
);

dbTest(
  'identity picker pages stay private and accept only current, noncyclic links through a remap',
  async ({ freshDb }) => {
    const hostile = '<img src=x onerror=alert(1)>';
    const people = Array.from({ length: 201 }, (_, index) => ({
      id: String(index),
      name: index ? 'Example Singer' + String(index) : hostile,
      email: 'singer' + String(index) + '@example.test',
    }));
    const fake = fakeJobConnector({ password, data: { people, things: [] } });
    const registration = {
      ...imports,
      connectors: [
        {
          ...fake,
          configSchema: ChoirGeniusConfig,
          credentialsSchema: ChoirGeniusCredentials,
        },
      ],
      stages: [
        identityStage([
          {
            sourceKind: 'choirgenius',
            recordKind: 'choirgenius.person',
            toCandidate(record, source) {
              const row = fake.records['choirgenius.person'].parse(record);
              return {
                key: { sourceId: source.id, type: 'cg.account', id: row.id },
                displayName: row.name,
                emails: [row.email],
                context: 'Synthetic',
                precedence: 1,
              };
            },
          },
        ]),
      ],
    };
    const f = await fixture(freshDb, registration);
    const drain = queueDrainer(
      freshDb,
      f,
      createImportWorker({
        ...registration,
        pool: f.pool,
        clock: f.clock,
        logger: f.logger,
        secrets: f.secrets.reader,
        objects: createMemoryObjectStore(),
        writers: [],
        http: () => ({
          fetch: () => Promise.reject(new Error('Unexpected network call')),
        }),
      }),
    );
    await f.save(await f.createSource());
    const run = 'runs/' + (await f.start()).id;
    await drain();
    type Cluster = components['schemas']['ImportReviewCluster'];
    type Page = { items: Cluster[]; nextCursor: string | null };
    const path = run + '/review-clusters';
    await f.send(path + '?limit=201', 'GET', undefined, 422);
    await f.send(path + '?cursor=' + VALID_ID, 'GET', undefined, 404);
    const page = await f.send<Page>(path + '?limit=200');
    expect(page.items).toHaveLength(200);
    expect(page.nextCursor).toBe(page.items.at(-1)?.id);
    const rest = await f.send<Page>(
      path + '?cursor=' + String(page.nextCursor),
    );
    expect(rest.items).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
    const clusters = [...page.items, ...rest.items];
    expect(new Set(clusters.map((c) => c.id)).size).toBe(201);
    const show = async (path: string) => {
      const read = (query: string) =>
        f.send<{
          items: components['schemas']['ReviewItem'][];
          nextCursor: string | null;
        }>(path + '/review-items?limit=200' + query);
      const first = await read('');
      return first.nextCursor
        ? [...first.items, ...(await read('&cursor=' + first.nextCursor)).items]
        : first.items;
    };
    const reviews = await show(run);
    expect(reviews).toHaveLength(201);
    expectNoCanaries([clusters, reviews], [importSourceBody.config.baseUrl]);
    const byKey = (id: string) => {
      const target = clusters.find((c) => c.clusterKey.id === id);
      const review = reviews.find(
        (item) =>
          item.proposal.kind === 'identity.unmatched' &&
          item.proposal.value.clusterKey?.id === id,
      );
      if (!target || !review) throw new Error('Missing synthetic identity');
      return { ...target, reviewItemId: review.id };
    };
    const a = byKey('0'),
      b = byKey('1'),
      c = byKey('2');
    expect(a.displayName).toBe(hostile);
    const link = (source: typeof a, target: Cluster) => ({
      reviewItemId: source.reviewItemId,
      value: {
        kind: 'identity.unmatched',
        value: {
          action: 'link',
          clusterKey: target.clusterKey,
          clusterRevision: target.clusterRevision,
        },
      } satisfies components['schemas']['ImportDecisionValue'],
    });
    const submit = (decisions: unknown[], status: number) =>
      f.send(run + '/decisions', 'POST', { decisions }, status);
    const ab = link(a, b);
    const skip = {
      reviewItemId: b.reviewItemId,
      value: { kind: 'identity.unmatched', value: 'skip' },
    };
    for (const invalid of [
      [link(a, a)],
      [ab, ab],
      [ab, link(b, a)],
      [ab, link(b, c)],
      [ab, skip],
    ]) {
      expect(await submit(invalid, 422)).toMatchObject({
        code: 'invalid_value',
        details: { index: invalid.length - 1 },
      });
    }
    await submit([{ ...ab, reviewItemId: a.id }], 404);
    await f.send(
      run + '/decisions/reset',
      'POST',
      { reviewItemIds: [a.id] },
      404,
    );
    await submit([link(a, { ...b, clusterRevision: c.clusterRevision })], 404);
    await submit(
      [link(a, { ...b, clusterKey: { ...b.clusterKey, sourceId: VALID_ID } })],
      404,
    );
    expect(await show(run)).toEqual(reviews);
    await submit([ab], 202);
    await drain();
    const updated = await f.send<Page>(path + '?limit=200');
    expect(updated.items).toHaveLength(200);
    expect(updated.items.some((r) => r.id === a.id)).toBe(false);
    expect(updated.items.find((r) => r.id === b.id)).toEqual(
      clusters.find((r) => r.id === b.id),
    );
    expect(
      (await f.send<components['schemas']['ImportRun']>(run)).counts.reviews,
    ).toEqual({
      'identity.unmatched': { pending: 0, decided: 1, defaulted: 200 },
    });
    const audit = schema.auditLog;
    const changes = (id: string) =>
      f.tenant(() =>
        f.sql
          .select({ op: audit.op })
          .from(audit)
          .where(
            and(
              eq(audit.orgId, ORG_A),
              eq(audit.tableName, 'import_review_cluster'),
              eq(audit.rowId, id),
            ),
          )
          .orderBy(audit.op),
      );
    expect(await changes(a.id)).toEqual([{ op: 'delete' }, { op: 'insert' }]);
    expect(await changes(b.id)).toEqual([{ op: 'insert' }]);
    expect(
      (await show(run)).find((r) => r.id === a.reviewItemId),
    ).toMatchObject({
      status: 'decided',
      decidedValue: ab.value,
    });
    await submit([skip], 422);
    await f.send(
      run + '/decisions/reset',
      'POST',
      { reviewItemIds: [a.reviewItemId] },
      202,
    );
    await drain();
    expect(await show(run)).toEqual(reviews);
    await submit([ab], 202);
    await drain();
    await f.send(run + '/cancel', 'POST', undefined, 202);
    await drain();
    const changed = people[1];
    if (!changed) throw new Error('Missing synthetic record');
    changed.name = 'Different Target';
    const next = 'runs/' + (await f.start()).id;
    await drain();
    const pending = (await show(next)).find((r) => r.status === 'pending');
    expect(pending).toMatchObject({
      kind: 'identity.unmatched',
      blocking: true,
      proposal: { value: { displayName: hostile, conflict: true } },
    });
    await f.send(
      next + '/review-clusters?cursor=' + b.id,
      'GET',
      undefined,
      404,
    );
    await f.send(
      next + '/decisions',
      'POST',
      { decisions: [{ ...ab, reviewItemId: pending?.id }] },
      404,
    );
    // A corrupt stored projection must fail closed without disclosing its contents.
    const table = schema.importReviewCluster;
    const invalid = {
      clusterKey: b.clusterKey,
      displayName: b.displayName,
      emails: b.emails,
      context: b.context,
      notes: password,
    };
    await f.tenant(() =>
      f.sql
        .update(table)
        .set({ preview: invalid })
        .where(
          and(
            eq(table.orgId, ORG_A),
            eq(table.runId, run.slice('runs/'.length)),
          ),
        ),
    );
    await f.send(path + '?limit=200', 'GET', undefined, 500);
    expectNoCanaries(
      [f.logs.text(), f.errors],
      [hostile, b.displayName, b.emails[0] ?? 'missing@example.test'],
    );
  },
);

dbTest(
  'a wipe must confirm the exact slug and replay a committed evaluation import',
  async ({ freshDb }) => {
    const { send, db } = await fixture(freshDb);
    expect(
      await send('runs', 'POST', { ...initial, wipe: true }, 422),
    ).toMatchObject({
      type: problemTypeUri('validation-failed'),
      errors: [{ pointer: '/body/mode' }],
    });
    for (const confirmSlug of [undefined, 'org-b', 'org-a '])
      expect(
        await send('runs', 'POST', { ...replay, confirmSlug }, 422),
      ).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code: 'confirm_mismatch',
      });
    expect(await send('runs', 'POST', replay, 409)).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'nothing_to_replay',
    });
    await seedOrgs(db, { live: [ORG_A] });
    expect(await send('runs', 'POST', replay, 409)).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'org_not_in_evaluation',
    });
    expect(await send('runs')).toEqual({ items: [], nextCursor: null });
  },
);

dbTest(
  'the HTTP wizard checks, maps, reviews, remaps, resets and commits via the real job queue',
  async ({ freshDb }) => {
    const storage = hostedFixture();
    const f = await fixture(freshDb, imports, storage.secrets);
    const foreign = 'orgs/' + ORG_B + '/imports/' + VALID_ID + '/control';
    await storage.objects.put(foreign, Uint8Array.of(1));
    const { app, db, sql, tenant, pool, clock, logger, secrets, send } = f;
    const spec = JSON.stringify(openApiDocument(app));
    expect(spec).toContain('fake.identity');
    expect(spec).not.toContain('identity.unmatched');
    await createSyntheticTables(db);
    await tenant(() =>
      sql.insert(syntheticPerson).values({
        id: SYNTHETIC_ACTOR,
        displayName: synthetic.name,
        email: synthetic.email,
      }),
    );
    const handlers = createImportWorker({
      ...imports,
      pool,
      clock,
      logger,
      objects: storage.objects,
      writers: [fakeWriter],
      secrets: secrets.reader,
      http: () => ({
        fetch: () => Promise.reject(new Error('Unexpected network call')),
      }),
    });
    const drain = queueDrainer(freshDb, f, handlers);
    await send('profile', 'GET', undefined, 404);
    const sourceId = await f.createSource();
    expect(await send('profile')).toMatchObject(profile);
    await f.save(sourceId);
    expect(await f.attachedRef(sourceId)).toMatch(/^gsm:tactus-import-/);
    expect(storage.worker.accessSecretVersion).not.toHaveBeenCalled();
    await send('sources/' + sourceId + '/check', 'POST', undefined, 202);
    await drain();
    expect(await send('sources')).toMatchObject({
      items: [{ id: sourceId, connectionStatus: 'ok' }],
    });
    expect(storage.worker.accessSecretVersion).toHaveBeenCalled();
    const started = await f.start();
    expect(started).toMatchObject({
      status: 'queued',
      requiresWipe: false,
      wipe: false,
      wipedAt: null,
      ...initial,
      progress: { phase: 'queued', done: 0 },
    });
    const run = 'runs/' + started.id;
    const review = run + '/review-items';
    const decisions = run + '/decisions';
    const preview = async (planned: number) => {
      const row = await send<components['schemas']['ImportRun']>(run);
      expect(row.status).toBe('awaiting_review');
      expect(row.counts.entities).toEqual({});
      // The two record kinds share one writer. Its aliases create no extra entities.
      expect(row.counts.planned).toEqual({ synthetic_parent: planned });
    };
    await drain();
    await preview(2);
    expect(
      storage.snapshots
        .keys()
        .some((key) =>
          key.startsWith('orgs/' + ORG_A + '/imports/' + started.id + '/'),
        ),
    ).toBe(true);
    type Item = { id: string; kind: string; status: string };
    type Page = { items: Item[]; reviewRevision: string };
    const { items, reviewRevision } = await send<Page>(review);
    expect(z.uuidv7().parse(reviewRevision)).not.toBe(started.id);
    expect(items).toMatchObject([
      { kind: 'fake.identity', status: 'pending' },
      { kind: 'fake.classification', status: 'defaulted' },
    ]);
    const answers = items.map(({ id, kind }) => ({
      reviewItemId: id,
      value: { kind, value: true },
    }));
    const invalid = await send(
      decisions,
      'POST',
      {
        decisions: [
          answers[0],
          {
            ...answers[1],
            value: { kind: 'fake.classification', value: 'invalid' },
          },
        ],
      },
      422,
    );
    expect(invalid).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'invalid_value',
      details: { index: 1 },
    });
    expect(
      await tenant(() =>
        sql
          .select()
          .from(schema.importDecision)
          .where(eq(schema.importDecision.orgId, ORG_A)),
      ),
    ).toEqual([]);
    expect(await send(review)).toEqual({
      items,
      nextCursor: null,
      reviewRevision,
    });
    const [first] = answers;
    if (!first) throw new Error('Missing review item');
    const submit = (answer: typeof first) =>
      send(decisions, 'POST', { decisions: [answer] }, 202);
    const mappingIds = new Set<string>();
    const drainRemap = async () => {
      const { progress } = await send<components['schemas']['ImportRun']>(run);
      expect(progress.phase).toBe('mapping');
      const mappingId = z.uuidv7().parse(progress.mappingId);
      expect(mappingIds.has(mappingId)).toBe(false);
      mappingIds.add(mappingId);
      const queued = await db.query(
        `select j.payload->'payload' as payload from graphile_worker._private_jobs j
         join graphile_worker.jobs v on v.id=j.id
         where v.task_identifier='import.map' and j.payload->>'orgId'=$1`,
        [ORG_A],
      );
      expect(queued.rows).toEqual([
        { payload: { runId: started.id, mappingId } },
      ]);
      await drain();
    };
    const exclude = { ...first, value: { ...first.value, value: false } };
    await submit(exclude);
    expect(await send(review)).toMatchObject({ reviewRevision: null });
    await drainRemap();
    await preview(1);
    const excluded = await send<Page>(review + '?status=decided');
    expect(excluded).toMatchObject({
      items: [{ id: first.reviewItemId, decidedValue: exclude.value }],
    });
    expect(excluded.reviewRevision).not.toBe(reviewRevision);
    // A delayed bulk save must leave the winner and every other item intact.
    const stale = {
      type: problemTypeUri('command-rejected'),
      code: 'review_changed',
    };
    expect(
      await send(
        decisions,
        'POST',
        {
          decisions: answers,
          expectedReviewRevision: reviewRevision,
        },
        409,
      ),
    ).toMatchObject(stale);
    expect(await send(review + '?status=decided')).toEqual(excluded);

    // Change the answer again after the reset has passed HTTP ID checks,
    // keeping the ID, fingerprint, counts and clock unchanged.
    const expectedReviewRevision = excluded.reviewRevision;
    const reviewItemIds = [first.reviewItemId];
    const check = importReads.checkReviewIds;
    const spy = vi
      .spyOn(importReads, 'checkReviewIds')
      .mockImplementationOnce(async (...args) => {
        await check(...args);
        await send(
          decisions,
          'POST',
          { decisions: [first], expectedReviewRevision },
          202,
        );
        await drainRemap();
      });
    try {
      expect(
        await send(
          decisions + '/reset',
          'POST',
          {
            reviewItemIds,
            expectedReviewRevision,
          },
          409,
        ),
      ).toMatchObject(stale);
    } finally {
      spy.mockRestore();
    }
    expect(
      await send(
        decisions,
        'POST',
        {
          decisions: [exclude],
          expectedReviewRevision,
        },
        409,
      ),
    ).toMatchObject(stale);
    const included = await send<Page>(review + '?status=decided');
    expect(included.items).toMatchObject([
      { id: first.reviewItemId, decidedValue: first.value },
    ]);
    expect(included.reviewRevision).not.toBe(expectedReviewRevision);
    await send(
      decisions + '/reset',
      'POST',
      { reviewItemIds, expectedReviewRevision: included.reviewRevision },
      202,
    );
    await drainRemap();
    await preview(2);
    expect(await send(review + '?status=pending')).toMatchObject({
      items: [{ id: first.reviewItemId }],
    });
    await submit(first);
    await drainRemap();
    expect(await send(run)).toMatchObject({
      status: 'awaiting_review',
      counts: { reviews: { 'fake.identity': { pending: 0 } } },
    });
    const { reviewRevision: readyRevision, ...pending } = await send<Page>(
      review + '?status=pending',
    );
    expect(pending).toEqual({ items: [], nextCursor: null });
    expect(z.uuidv7().safeParse(readyRevision).success).toBe(true);
    await send(run + '/commit', 'POST', undefined, 202);
    await drain();
    expect(storage.snapshots.keys()).toEqual([foreign]);
    const committed = await send<components['schemas']['ImportRun']>(run);
    expect(committed.counts).not.toHaveProperty('planned');
    expect(committed).toMatchObject({
      status: 'committed',
      requiresWipe: true,
      finishedAt: SYNTHETIC_NOW.toString(),
      counts: { entities: { synthetic_parent: { created: 2 } } },
    });
    expect(
      await tenant(() =>
        sql
          .select()
          .from(schema.externalRef)
          .where(eq(schema.externalRef.orgId, ORG_A)),
      ),
    ).toHaveLength(4);
    for (const mode of ['initial', 'replay']) {
      expect(
        await send('runs', 'POST', { ...initial, mode }, 409),
      ).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code: 'wipe_required',
      });
    }
    const repeated = await send<components['schemas']['ImportRun']>(
      'runs',
      'POST',
      replay,
      201,
    );
    expect(repeated).toMatchObject({
      status: 'queued',
      wipe: true,
      wipedAt: null,
    });
    expect(repeated).not.toHaveProperty('confirmSlug');
    const originalStart = () =>
      tenant(
        async () =>
          (
            await db.query<{ event: unknown }>(
              "select to_jsonb(e) as event from domain_event e where org_id=$1 and type='import.run_started' and payload->>'runId'=$2",
              [ORG_A, repeated.id],
            )
          ).rows,
      );
    const startedReplay = await originalStart();
    expect(startedReplay).toMatchObject([
      {
        event: {
          command: 'import.start_run',
          actor_kind: 'person',
          actor_id: ADMIN,
          payload: { runId: repeated.id, mode: 'replay', wipe: true },
        },
      },
    ]);
    await drain();
    expect(storage.snapshots.keys()).toEqual([foreign]);
    expect(storage.secrets.size()).toBe(1);
    const wiped = {
      id: repeated.id,
      status: 'committed',
      requiresWipe: true,
      wipe: true,
      wipedAt: SYNTHETIC_NOW.toString(),
    };
    expect(await send('runs/' + repeated.id)).toMatchObject(wiped);
    expect(await originalStart()).toEqual(startedReplay);
    const { items: summaries } = await send<{
      items: components['schemas']['ImportRunSummary'][];
    }>('runs');
    expect(summaries).toContainEqual(expect.objectContaining(wiped));
  },
);

dbTest(
  'hosted credential replacement, race cleanup and foreign denial use only the API writer',
  async ({ freshDb }) => {
    const storage = hostedFixture();
    const f = await fixture(freshDb, undefined, storage.secrets);
    const id = await f.createSource();
    const other = await orgRequest(f.app, { personId: ADMIN, orgId: ORG_B });
    const denied = await other('imports/sources/' + id + '/credentials', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    });
    expect(denied.status).toBe(404);
    expectNoCanaries(await denied.text(), [password, credentials.username]);
    expect(storage.client.createSecret).not.toHaveBeenCalled();
    await f.save(id);
    expect(storage.client.createSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        parent: 'projects/synthetic-project',
        secret: {
          replication: {
            userManaged: { replicas: [{ location: 'us-east1' }] },
          },
          labels: {
            'tactus-org': ORG_A,
            'tactus-purpose': 'import-credential',
          },
        },
      }),
    );
    f.afterNextPut(() => f.save(id));
    await f.save(id, 422);
    const winner = f.refs[2];
    if (!winner) throw new Error('Missing synthetic credential');
    expect(await f.attachedRef(id)).toBe(winner);
    expect(storage.secrets.size()).toBe(1);
    // The winner deletes its predecessor. Reconciliation then retries that
    // missing ref and deletes only the losing candidate.
    const [previous, loser] = storage.client.addSecretVersion.mock.calls;
    expect(storage.client.deleteSecret.mock.calls).toEqual([
      [{ name: previous?.[0].parent }],
      [{ name: previous?.[0].parent }],
      [{ name: loser?.[0].parent }],
    ]);
    expect(f.logs.text()).not.toContain('import credential cleanup failed');
    storage.client.addSecretVersion.mockRejectedValueOnce(new Error(password));
    await f.save(id, 500);
    expect(await f.attachedRef(id)).toBe(winner);
    expect(storage.secrets.size()).toBe(1);
    expect(storage.worker.accessSecretVersion).not.toHaveBeenCalled();
    await expect(storage.secrets.reader.get(winner)).resolves.toBe(
      JSON.stringify(credentials),
    );
    await f.send('sources/' + id, 'DELETE', undefined, 204);
    expect(storage.secrets.size()).toBe(0);
  },
);

dbTest(
  'invariant 55: credentials are write-only and each committed replacement or deletion destroys the previous secret',
  async ({ freshDb }) => {
    const { send, save, store, refs, secrets, createSource } =
      await fixture(freshDb);
    const id = await createSource();
    const source = 'sources/' + id;
    const expected = {
      ...importSourceBody,
      id,
      connectorEnabled: true,
      hasCredentials: false,
      connectionStatus: 'untested',
      connectionCheckedAt: null,
      lastFetchedAt: null,
    };
    expect(await send('sources')).toEqual({ items: [expected] });
    await send(source + '/credentials', 'PUT', { token }, 422);
    await send(
      source + '/credentials',
      'PUT',
      { ...credentials, [token]: password },
      422,
    );
    await send('sources/' + VALID_ID + '/credentials', 'PUT', credentials, 404);
    expect(store).not.toHaveBeenCalled();
    await save(id);
    expect(store).toHaveBeenCalledWith({
      orgId: ORG_A,
      name: 'import-' + id,
      value: JSON.stringify(credentials),
    });
    await save(id);
    expect(new Set(refs).size).toBe(2);
    expect(secrets.size()).toBe(1);
    const [first, second] = refs;
    if (!first || !second) throw new Error('Missing synthetic secrets');
    await expect(secrets.reader.get(first)).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(secrets.reader.get(second)).resolves.toBe(
      JSON.stringify(credentials),
    );
    expect(await send('sources')).toEqual({
      items: [{ ...expected, hasCredentials: true }],
    });
    expect(await send(source, 'PATCH', { label: 'Updated' })).toEqual({
      ...expected,
      label: 'Updated',
      hasCredentials: true,
    });
    await send(source, 'DELETE', undefined, 204);
    expect(secrets.size()).toBe(0);
  },
);

dbTest(
  'a stale ChoirGenius form cannot write credentials or queue a check for a different site',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const id = await f.createSource();
    const source = 'sources/' + id;
    const target = source + '/credentials';
    const input = {
      ...credentials,
      expectedBaseUrl: importSourceBody.config.baseUrl,
    };
    const config = {
      ...importSourceBody.config,
      baseUrl: 'https://other.choirgenius.com',
    };
    // A different admin edits the unbound source before this tab submits.
    await f.send(source, 'PATCH', { config });
    await f.send('sources/' + VALID_ID + '/credentials', 'PUT', input, 404);
    await f.send(target, 'PUT', { ...input, expectedBaseUrl: password }, 422);
    const failure = await f.send(target, 'PUT', input, 409);
    expect(failure).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'source_changed',
      detail: 'The change was refused.',
    });
    expectNoCanaries(
      [failure, f.logs.text(), f.errors],
      [input.expectedBaseUrl, config.baseUrl],
    );
    expect(f.store).not.toHaveBeenCalled();
    expect(f.secrets.size()).toBe(0);
    expect(await f.attachedRef(id)).toBeNull();
    const events = await f.tenant(() =>
      f.db.query(
        "select id from domain_event where org_id=$1 and type='import.source_credentials_set'",
        [ORG_A],
      ),
    );
    expect(events.rows).toHaveLength(0);
    const jobs = await f.db.query(
      "select id from graphile_worker.jobs where task_identifier='import.check_source'",
    );
    expect(jobs.rows).toHaveLength(0);

    // A refreshed form can bind the same origin, without storing the precondition.
    await f.send(
      target,
      'PUT',
      { ...input, expectedBaseUrl: config.baseUrl + '/' },
      204,
    );
    expect(f.store).toHaveBeenCalledExactlyOnceWith({
      orgId: ORG_A,
      name: 'import-' + id,
      value: JSON.stringify(credentials),
    });
    expect(await f.attachedRef(id)).toBe(f.refs[0]);
  },
);

dbTest(
  'changing the ChoirGenius origin during credential storage cannot redirect a login',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const id = await f.createSource();
    const config: ChoirGeniusConfig = {
      ...importSourceBody.config,
      baseUrl: 'https://other.choirgenius.com',
    };
    const edit = () => f.send('sources/' + id, 'PATCH', { config });
    f.afterNextPut(edit);
    expect(await f.save(id, 422)).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'invalid_config',
    });
    expect(await f.attachedRef(id)).toBeNull();
    expect(f.secrets.size()).toBe(0);
    expect(await f.send('sources')).toMatchObject({
      items: [{ id, config, hasCredentials: false }],
    });
    expect(
      (
        await f.db.query(
          "select id from graphile_worker.jobs where task_identifier='import.check_source'",
        )
      ).rows,
    ).toEqual([]);

    // A trailing slash and a different history window still target the same site.
    config.baseUrl += '/';
    config.historyFrom = '2025-01-01';
    f.afterNextPut(edit);
    await f.save(id);
    expect(await f.attachedRef(id)).toBe(f.refs[1]);
    expect(f.secrets.size()).toBe(1);
  },
);

for (const prior of ['unbound', 'bound']) {
  dbTest(
    'a competing credential save keeps its reference when initially ' + prior,
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const id = await f.createSource();
      if (prior === 'bound') await f.save(id);
      f.afterNextPut(() => f.save(id));
      expect(await f.save(id, 422)).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code: 'invalid_config',
      });
      const winner = f.refs[prior === 'bound' ? 2 : 1];
      if (!winner) throw new Error('Missing synthetic secret');
      expect(await f.attachedRef(id)).toBe(winner);
      await expect(f.secrets.reader.get(winner)).resolves.toBe(
        JSON.stringify(credentials),
      );
      expect(f.secrets.size()).toBe(1);
    },
  );
}

dbTest(
  'deleting a source during credential replacement leaves neither secret behind',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const id = await f.createSource();
    await f.save(id);
    f.afterNextPut(() => f.send('sources/' + id, 'DELETE', undefined, 204));
    await f.save(id, 404);
    expect(await f.attachedRef(id)).toBeUndefined();
    expect(f.secrets.size()).toBe(0);
  },
);

dbTest(
  'rejecting a repeated writer reference leaves the attached secret intact',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const id = await f.createSource();
    await f.save(id);
    const [ref] = f.refs;
    if (!ref) throw new Error('Missing synthetic secret');
    f.store.mockResolvedValueOnce(ref);
    await f.save(id, 422);
    expect(await f.attachedRef(id)).toBe(ref);
    await expect(f.secrets.reader.get(ref)).resolves.toBe(
      JSON.stringify(credentials),
    );
  },
);

const commitOutcomes = ['committed', 'rolled back', 'unverifiable'] as const;

// Drop the acknowledgement on the command's actual Postgres connection.
function failNextCommit(
  pool: Pool,
  ref: string,
  outcome: (typeof commitOutcomes)[number],
  afterRollback?: () => Promise<unknown>,
) {
  const failure = new Error('Synthetic connection failure', {
    cause: { ref, password },
  });
  pool.once('acquire', (client: PoolClient) => {
    client.query = new Proxy(client.query.bind(client), {
      apply(query, receiver: unknown, args: unknown[]): unknown {
        if (args[0] !== 'commit') return Reflect.apply(query, receiver, args);
        client.query = query;
        if (outcome === 'rolled back') {
          if (!afterRollback) return Promise.reject(failure);
          return client.query('rollback').then(async () => {
            await afterRollback();
            throw failure;
          });
        }
        return client.query('commit').then(() => {
          if (outcome === 'unverifiable') {
            pool.once('acquire', (next: PoolClient) => {
              vi.spyOn(next, 'query').mockImplementationOnce(() => {
                throw failure;
              });
            });
          }
          throw failure;
        });
      },
    });
  });
}

// Interleave a second request or a connection fault after the real tenant read.
async function deleteAfterRead(
  f: Awaited<ReturnType<typeof fixture>>,
  id: string,
  status: number,
  hook: () => unknown,
) {
  const read = importReads.credentialTarget;
  const spy = vi
    .spyOn(importReads, 'credentialTarget')
    .mockImplementationOnce(async (...args) => {
      const observed = await read(...args);
      await hook();
      return observed;
    });
  try {
    return await f.send('sources/' + id, 'DELETE', undefined, status);
  } finally {
    spy.mockRestore();
  }
}

for (const outcome of commitOutcomes) {
  dbTest(
    'a failed COMMIT acknowledgement preserves the current secret when ' +
      outcome,
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const id = await f.createSource();
      await f.save(id);
      f.afterNextPut((ref) => {
        failNextCommit(f.pool, ref, outcome);
      });
      await f.save(id, 500);
      const [original, replacement] = f.refs;
      if (!original || !replacement)
        throw new Error('Missing synthetic secrets');
      const current = outcome === 'rolled back' ? original : replacement;
      expect(await f.attachedRef(id)).toBe(current);
      await expect(f.secrets.reader.get(current)).resolves.toBe(
        JSON.stringify(credentials),
      );
      if (outcome === 'unverifiable') {
        expect(f.secrets.size()).toBe(2);
        expect(f.logs.records()).toContainEqual(
          expect.objectContaining({
            level: 'warn',
            msg: 'import credential cleanup failed',
          }),
        );
      } else {
        expect(f.secrets.size()).toBe(1);
      }
    },
  );
  dbTest(
    'source deletion reconciles a failed COMMIT acknowledgement when ' +
      outcome,
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const id = await f.createSource();
      await f.save(id);
      const [original] = f.refs;
      if (!original) throw new Error('Missing synthetic secret');
      const destroy = vi.spyOn(f.secrets.writer, 'destroy');
      await deleteAfterRead(f, id, 500, () => {
        failNextCommit(f.pool, original, outcome);
      });
      const deleted = outcome !== 'rolled back';
      expect(await f.attachedRef(id)).toBe(deleted ? undefined : original);
      const events = await f.tenant(() =>
        f.db.query(
          "select id from domain_event where org_id=$1 and type='import.source_deleted'",
          [ORG_A],
        ),
      );
      expect(events.rows).toHaveLength(deleted ? 1 : 0);
      if (outcome === 'committed') {
        expect(destroy).toHaveBeenCalledExactlyOnceWith(original);
        expect(f.secrets.size()).toBe(0);
      } else {
        expect(destroy).not.toHaveBeenCalled();
        await expect(f.secrets.reader.get(original)).resolves.toBe(
          JSON.stringify(credentials),
        );
      }
      if (outcome === 'unverifiable')
        expect(f.logs.records()).toContainEqual(
          expect.objectContaining({
            level: 'warn',
            msg: 'import credential cleanup failed',
          }),
        );
    },
  );
}

dbTest(
  'source deletion preserves a replacement saved between rollback and reconciliation',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const id = await f.createSource();
    await f.save(id);
    const original = f.refs[0];
    if (!original) throw new Error('Missing synthetic secret');
    const destroy = vi.spyOn(f.secrets.writer, 'destroy');
    await deleteAfterRead(f, id, 500, () => {
      failNextCommit(f.pool, original, 'rolled back', () => f.save(id));
    });
    const replacement = f.refs[1];
    if (!replacement) throw new Error('Missing replacement');
    expect(await f.attachedRef(id)).toBe(replacement);
    expect(destroy).not.toHaveBeenCalledWith(replacement);
    expect(f.secrets.size()).toBe(1);
    await expect(f.secrets.reader.get(replacement)).resolves.toBe(
      JSON.stringify(credentials),
    );
  },
);

for (const prior of ['unbound', 'bound']) {
  dbTest(
    'source deletion cannot remove a competing credential save when initially ' +
      prior,
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const id = await f.createSource();
      if (prior === 'bound') await f.save(id);
      const destroy = vi.spyOn(f.secrets.writer, 'destroy');
      expect(await deleteAfterRead(f, id, 422, () => f.save(id))).toMatchObject(
        {
          type: problemTypeUri('command-rejected'),
          code: 'invalid_config',
        },
      );
      const current = f.refs.at(-1);
      if (!current) throw new Error('Missing synthetic secret');
      expect(await f.attachedRef(id)).toBe(current);
      expect(f.secrets.size()).toBe(1);
      expect(destroy).toHaveBeenCalledTimes(prior === 'bound' ? 1 : 0);
      await expect(f.secrets.reader.get(current)).resolves.toBe(
        JSON.stringify(credentials),
      );
    },
  );
}

dbTest(
  'a grant revoked during put rolls back the reference change and destroys only the new secret',
  async ({ freshDb }) => {
    const {
      db,
      save,
      refs,
      secrets,
      createSource,
      attachedRef,
      afterNextPut,
      tenant,
    } = await fixture(freshDb);
    const id = await createSource();
    await save(id);
    afterNextPut(async () => {
      // The second, transactional authorization check must still take effect.
      await tenant(() =>
        db.query(
          "update role_assignment set valid_during=tstzrange(lower(valid_during),public.tactus_now(),'[)') where org_id=$1 and role='org_admin'",
          [ORG_A],
        ),
      );
    });
    expect(await save(id, 403)).toMatchObject({
      type: problemTypeUri('forbidden'),
    });
    expect(secrets.size()).toBe(1);
    expect(new Set(refs).size).toBe(2);
    const [old, current] = refs;
    if (!old || !current) throw new Error('Missing synthetic secrets');
    await expect(secrets.reader.get(current)).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(secrets.reader.get(old)).resolves.toBe(
      JSON.stringify(credentials),
    );
    expect(await attachedRef(id)).toBe(old);
  },
);

dbTest(
  'invariant 10: provider failures cannot expose a credential or reference to a problem, log or reporter',
  async ({ freshDb }) => {
    const { save, send, refs, errors, createSource, secrets, logs, store } =
      await fixture(freshDb);
    const id = await createSource();
    store.mockRejectedValueOnce(
      new Error('Synthetic failure', { cause: credentials }),
    );
    await save(id, 500);
    expect(errors).toHaveLength(1);
    expect(secrets.size()).toBe(0);
    await save(id);
    secrets.writer.destroy = (ref) =>
      Promise.reject(
        new Error('Synthetic failure', { cause: { ref, password } }),
      );
    await save(id);
    await send('sources/' + id, 'DELETE', undefined, 204);
    expect(
      logs
        .records()
        .filter((record) => (record as { level: string }).level === 'warn'),
    ).toMatchObject([
      { msg: 'import credential cleanup failed' },
      { msg: 'import credential cleanup failed' },
    ]);
    expectNoCanaries(
      [logs.text(), errors],
      [...refs, password, 'import-' + id],
    );
  },
);

dbTest(
  'source writes reject invalid PostgreSQL text and unknown config keys before storage',
  async ({ freshDb }) => {
    const registration = defaultImportRegistration(
      importFlagsFromEnv({ TACTUS_MONDAY_IMPORT_ORGS: ORG_A }),
    );
    const { send } = await fixture(freshDb, registration);
    await send('profile', 'PUT', profile);
    const source = {
      connector: 'monday',
      label: '  𝄞  ',
      config: { workspaceId: '1', columns: { voicePart: '𝄢' } },
    };
    async function reject(path: string, method: 'POST' | 'PATCH') {
      for (const config of [
        { ...source.config, ['__proto__']: token },
        { ...source.config, columns: { ['__proto__']: token } },
      ]) {
        const body = method === 'POST' ? { ...source, config } : { config };
        const problem = ProblemSchema.parse(
          await send(path, method, body, 422),
        );
        expect(problem.type).toBe(problemTypeUri('validation-failed'));
        expect(problem.errors?.[0]?.pointer).toMatch(/^\/body\/config(?:\/|$)/);
      }
      for (const suffix of ['\0', '\ud800', '\udc00']) {
        const invalid = token + suffix;
        for (const [field, patch] of [
          ['label', { label: invalid }],
          [
            'config',
            { config: { ...source.config, columns: { voicePart: invalid } } },
          ],
        ] as const) {
          const body = method === 'POST' ? { ...source, ...patch } : patch;
          const problem = await send(path, method, body, 422);
          expect(ProblemSchema.parse(problem).errors?.[0]?.pointer).toBe(
            '/body/' + field,
          );
        }
      }
    }
    await reject('sources', 'POST');
    const saved = await send<components['schemas']['ImportSource.monday']>(
      'sources',
      'POST',
      source,
      201,
    );
    expect(saved).toMatchObject({ label: '𝄞', config: source.config });
    await reject('sources/' + saved.id, 'PATCH');
    expect(await send('sources')).toEqual({ items: [saved] });
  },
);

dbTest(
  'Monday configuration uses the registered schema and keeps credentials private for eligible orgs',
  async ({ freshDb }) => {
    const registration = defaultImportRegistration(
      importFlagsFromEnv({ TACTUS_MONDAY_IMPORT_ORGS: ORG_A }),
    );
    const { app, createSource, send, store, refs, secrets } = await fixture(
      freshDb,
      registration,
    );
    const other = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    const list = (enabled: boolean) => ({
      items: [
        { connector: 'choirgenius', enabled: true },
        { connector: 'monday', enabled },
      ],
    });
    expect(await send('connectors')).toEqual(list(true));
    expect(await (await other('imports/connectors')).json()).toEqual(
      list(false),
    );
    const id = await createSource();
    const config = { workspaceId: '1' };
    const source = {
      label: 'Synthetic Monday',
      connector: 'monday',
      config,
    } satisfies components['schemas']['CreateImportSource.monday'];
    for (const invalid of [
      { workspaceId: 'nonnumeric' },
      { ...config, token },
      { ...config, columns: { token } },
      { ...config, rosterBoardPattern: '(.*)+' },
      importSourceBody.config,
    ]) {
      const problem = await send(
        'sources',
        'POST',
        { ...source, config: invalid },
        422,
      );
      expect(ProblemSchema.parse(problem).errors?.[0]?.pointer).toMatch(
        /^\/body\/config(?:\/|$)/,
      );
    }
    const monday = await send<components['schemas']['ImportSource.monday']>(
      'sources',
      'POST',
      source,
      201,
    );
    expectTypeOf(monday.config).toExtend<MondayConfig>();
    expect(monday).toMatchObject({
      config: MondayConfig.parse(config),
      connectorEnabled: true,
    });
    const edited = { ...config, columns: { voicePart: 'Synthetic section' } };
    expect(
      await send('sources/' + monday.id, 'PATCH', { config: edited }),
    ).toMatchObject({
      config: MondayConfig.parse(edited),
    });
    const target = 'sources/' + monday.id + '/credentials';
    for (const input of [
      credentials,
      { token: '' },
      { token: token + ' ' },
      { token: token.repeat(150) },
      { token, workspaceId: config.workspaceId },
      { token, expectedBaseUrl: importSourceBody.config.baseUrl },
    ])
      await send(target, 'PUT', input, 422);
    await send(target, 'PUT', { token }, 204);
    expect(store).toHaveBeenCalledExactlyOnceWith({
      orgId: ORG_A,
      name: 'import-' + monday.id,
      value: JSON.stringify({ token }),
    });
    expect(secrets.size()).toBe(1);
    expect(refs).toHaveLength(1);
    expect(await send('sources')).toMatchObject({
      items: [
        { hasCredentials: false },
        {
          hasCredentials: true,
          connectorEnabled: true,
          config: MondayConfig.parse(edited),
        },
      ],
    });
    for (const invalid of [
      config,
      { ...importSourceBody.config, [token]: password },
    ]) {
      for (const problem of [
        await send(
          'sources',
          'POST',
          { ...importSourceBody, config: invalid },
          422,
        ),
        await send('sources/' + id, 'PATCH', { config: invalid }, 422),
      ]) {
        const { type, errors } = ProblemSchema.parse(problem);
        expect(type).toBe(problemTypeUri('validation-failed'));
        expect(errors?.[0]?.pointer).toMatch(/^\/body\/config(?:\/|$)/);
      }
    }
  },
);

dbTest(
  'revoking the Monday flag prevents new credentials and runs while preserving the source for removal',
  async ({ freshDb }) => {
    let flags = importFlagsFromEnv({ TACTUS_MONDAY_IMPORT_ORGS: ORG_A });
    const f = await fixture(
      freshDb,
      defaultImportRegistration({
        connectorEnabled: (orgId, kind) => flags.connectorEnabled(orgId, kind),
      }),
    );
    await f.send('profile', 'PUT', profile);
    const { id } = await f.send<{ id: string }>(
      'sources',
      'POST',
      {
        connector: 'monday',
        config: { workspaceId: '1' },
        label: 'Synthetic Monday',
      },
      201,
    );
    const source = 'sources/' + id;
    const target = source + '/credentials';
    await f.send(target, 'PUT', { token }, 204);
    flags = importFlagsFromEnv({});
    expect(await f.send('sources')).toMatchObject({
      items: [{ id, hasCredentials: true, connectorEnabled: false }],
    });
    for (const problem of [
      await f.send(target, 'PUT', { token }, 409),
      await f.send('runs', 'POST', initial, 409),
    ]) {
      expect(problem).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code: 'connector_disabled',
      });
    }
    expect(f.store).toHaveBeenCalledTimes(1);
    await f.send(source, 'DELETE', undefined, 204);
    expect(f.secrets.size()).toBe(0);
  },
);

test('credential lengths and whitespace follow the write-only contract', () => {
  const cg = ImportCredentials.choirgenius;
  expect(
    cg.safeParse({ username: 'u'.repeat(254), password: 'p'.repeat(1024) })
      .success,
  ).toBe(true);
  for (const invalid of [
    { username: '' },
    { username: 'u'.repeat(255) },
    { password: '' },
    { password: 'p'.repeat(1025) },
  ])
    expect(cg.safeParse({ ...credentials, ...invalid }).success).toBe(false);
  expect(
    ImportCredentials.monday.safeParse({ token: 'x'.repeat(4096) }).success,
  ).toBe(true);
  for (const value of ['', 'a\tb', 'a b', 'x'.repeat(4097)])
    expect(ImportCredentials.monday.safeParse({ token: value }).success).toBe(
      false,
    );
});

async function seedReview(
  f: Awaited<ReturnType<typeof fixture>>,
  count: number,
) {
  const sourceId = await f.createSource();
  await f.save(sourceId);
  const { id: runId } = await f.start();
  const orgId = ORG_A;
  const secret = canary('subject-key');
  const rows: (typeof schema.importReviewItem.$inferInsert)[] = Array.from(
    { length: count },
    (_, i) => ({
      orgId,
      runId,
      id: uuidv7(f.clock),
      subjectKey: secret + String(i),
      kind: i % 2 === 0 ? 'fake.identity' : 'fake.classification',
      fingerprint: 'b'.repeat(64),
      blocking: i % 3 === 0,
      status: i % 3 === 0 ? 'pending' : 'defaulted',
      proposal:
        i % 2 === 0
          ? { name: synthetic.name, email: synthetic.email }
          : { label: 'Synthetic' },
      defaultValue: true,
      // Descending insertion order with a tie on each pair.
      sortKey: String(count - Math.floor(i / 2)).padStart(4, '0'),
    }),
  );
  await f.tenant(async () => {
    const run = schema.importRun;
    await f.sql
      .update(run)
      .set({ status: 'awaiting_review' })
      .where(and(eq(run.orgId, orgId), eq(run.id, runId)));
    await f.sql.insert(schema.importReviewItem).values(rows);
    const [first] = rows;
    if (!first) throw new Error('Missing review item');
    const [profile] = await f.sql
      .select({ id: schema.importProfile.id })
      .from(schema.importProfile)
      .where(eq(schema.importProfile.orgId, orgId));
    if (!profile) throw new Error('Missing import profile');
    await f.sql.insert(schema.importDecision).values({
      orgId,
      id: uuidv7(f.clock),
      profileId: profile.id,
      kind: first.kind,
      subjectKey: first.subjectKey,
      fingerprint: 'a'.repeat(64),
      value: false,
    });
  });
  return { sourceId, runId, rows, secret };
}

dbTest(
  'admins can review personal addresses and rename long groups, but cannot answer an email preview',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { runId, rows } = await seedReview(f, 2);
    const [group, contacts] = rows;
    if (!group || !contacts) throw new Error('Missing synthetic reviews');
    const item = schema.importReviewItem;
    const name = 'x'.repeat(121);
    const email = canary('address') + '@example.test';
    const proposal = {
      displayName: synthetic.name,
      emails: [synthetic.email, email],
    };
    const target = (id: string) =>
      and(eq(item.orgId, ORG_A), eq(item.runId, runId), eq(item.id, id));
    await f.tenant(async () => {
      await f.sql
        .update(item)
        .set({
          kind: 'taxonomy.cg_label',
          proposal: { name, invalidName: true },
          defaultValue: { action: 'drop' },
        })
        .where(target(group.id));
      await f.sql
        .update(item)
        .set({
          kind: 'people.emails',
          proposal,
          defaultValue: 'first',
        })
        .where(target(contacts.id));
    });
    const path = 'runs/' + runId;
    const reviews = path + '/review-items';
    const member = await orgRequest(f.app, { personId: MEMBER, orgId: ORG_A });
    const denied = await member('imports/' + reviews);
    expect(denied.status).toBe(403);
    const display = { kind: 'people.emails', value: 'first' } as const;
    expect(await f.send(reviews + '?kind=people.emails')).toMatchObject({
      items: [
        {
          proposal: { kind: display.kind, value: proposal },
          defaultValue: display,
          blocking: false,
          status: 'defaulted',
        },
      ],
    });
    expect(await f.send(reviews + '?kind=taxonomy.cg_label')).toMatchObject({
      items: [
        {
          proposal: { value: { name, invalidName: true } },
          blocking: true,
          status: 'pending',
        },
      ],
    });
    const rename = {
      reviewItemId: group.id,
      value: {
        kind: 'taxonomy.cg_label',
        value: { action: 'group', name: 'Synthetic group' },
      } satisfies components['schemas']['ImportDecisionValue'],
    };
    for (const suffix of ['\0', '\ud800', '\udc00']) {
      const badName = { ...rename.value.value, name: token + suffix };
      expect(
        await f.send(
          path + '/decisions',
          'POST',
          {
            decisions: [
              { ...rename, value: { ...rename.value, value: badName } },
            ],
          },
          422,
        ),
      ).toMatchObject({ code: 'invalid_value', details: { index: 0 } });
    }
    const invalid = await f.send(
      path + '/decisions',
      'POST',
      {
        decisions: [rename, { reviewItemId: contacts.id, value: display }],
      },
      422,
    );
    expect(invalid).toMatchObject({
      code: 'invalid_value',
      details: { index: 1 },
    });
    expect(await f.send(reviews + '?status=decided')).toMatchObject({
      items: [],
    });
    await f.send(path + '/decisions', 'POST', { decisions: [rename] }, 202);
    expectNoCanaries(
      [await denied.text(), invalid, f.logs.text(), f.errors],
      [email],
    );
  },
);

dbTest(
  'unknown keys on a tagged email match reject the whole batch at the submitted index',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { runId, rows } = await seedReview(f, 2);
    const item = schema.importReviewItem;
    const kind = 'identity.email_match';
    const side = { displayName: synthetic.name, emails: [synthetic.email] };
    await f.tenant(() =>
      f.sql
        .update(item)
        .set({
          kind,
          proposal: {
            left: { ...side, context: 'CG' },
            right: { ...side, context: 'Monday' },
          },
          defaultValue: 'different',
        })
        .where(and(eq(item.orgId, ORG_A), eq(item.runId, runId))),
    );
    const path = 'runs/' + runId;
    const answer = { kind, value: 'same' };
    const submit = (value: unknown, status: number) =>
      f.send(
        path + '/decisions',
        'POST',
        {
          decisions: [
            { reviewItemId: rows[0]?.id, value: answer },
            { reviewItemId: rows[1]?.id, value },
          ],
        },
        status,
      );
    for (const key of ['extra', '__proto__'])
      expect(await submit({ ...answer, [key]: token }, 422)).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code: 'invalid_value',
        details: { index: 1 },
      });
    expect(await f.send(path + '/review-items?status=decided')).toMatchObject({
      items: [],
    });
    await submit(answer, 202);
  },
);

dbTest(
  'identity links can merge a partial name match but must keep distinct retained people separate',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { runId, rows } = await seedReview(f, 2);
    const item = schema.importReviewItem;
    const kind = 'identity.link';
    const left = { displayName: synthetic.name, emails: [], context: 'CG' };
    const right = {
      displayName: 'Synthetic Middle Person',
      emails: [],
      context: 'Monday',
    };
    await f.tenant(async () => {
      for (const [index, { id }] of rows.entries()) {
        const reason = index === 0 ? 'partial_name' : 'existing_entities';
        await f.sql
          .update(item)
          .set({
            kind,
            proposal: { left, right, reason },
            defaultValue: 'different',
            blocking: true,
            status: 'pending',
          })
          .where(
            and(eq(item.orgId, ORG_A), eq(item.runId, runId), eq(item.id, id)),
          );
      }
    });
    const path = 'runs/' + runId;
    const submit = (retained: 'same' | 'different', status: number) =>
      f.send(
        path + '/decisions',
        'POST',
        {
          decisions: [
            { reviewItemId: rows[0]?.id, value: { kind, value: 'same' } },
            { reviewItemId: rows[1]?.id, value: { kind, value: retained } },
          ],
        },
        status,
      );
    expect(await submit('same', 422)).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'invalid_value',
      details: { index: 1 },
    });
    expect(await f.send(path + '/review-items?status=decided')).toMatchObject({
      items: [],
    });
    await submit('different', 202);
  },
);

dbTest(
  'an identity conflict cannot authorize merging two retained people',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { runId, rows } = await seedReview(f, 1);
    const kind = 'identity.link';
    const item = schema.importReviewItem;
    const side = {
      displayName: 'Synthetic Singer',
      context: 'Synthetic',
      emails: [],
    };
    await f.tenant(() =>
      f.sql
        .update(item)
        .set({
          kind,
          proposal: { left: side, right: side, reason: 'existing_entities' },
          defaultValue: 'different',
        })
        .where(and(eq(item.orgId, ORG_A), eq(item.runId, runId))),
    );
    const submit = (value: string, status: number) =>
      f.send(
        'runs/' + runId + '/decisions',
        'POST',
        {
          decisions: [{ reviewItemId: rows[0]?.id, value: { kind, value } }],
        },
        status,
      );
    expect(await submit('same', 422)).toMatchObject({
      code: 'invalid_value',
      details: { index: 0 },
    });
    await submit('different', 202);
  },
);

for (const kind of [
  'identity.partition',
  'identity.unmatched',
  'attendance.unresolved_row',
] as const)
  dbTest(
    'invariant 2: ' + kind + ' answers must refer to sources in the run’s org',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const { sourceId, runId, rows } = await seedReview(f, 1);
      const other = await orgRequest(f.app, { personId: ADMIN, orgId: ORG_B });
      const request = (method: string, body: unknown) => ({
        method,
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      });
      expect(
        (await other('imports/profile', request('PUT', profile))).status,
      ).toBe(200);
      const foreign = await other(
        'imports/sources',
        request('POST', importSourceBody),
      );
      expect(foreign.status).toBe(201);
      const { id } = z.object({ id: z.uuid() }).parse(await foreign.json());
      const value = (sourceId: string) => {
        const key = { sourceId, type: 'cg.account', id: '1' };
        if (kind === 'identity.unmatched')
          return {
            action: 'link',
            clusterKey: key,
            clusterRevision: 'a'.repeat(64),
          };
        return kind === 'identity.partition'
          ? [[key]]
          : { action: 'assign', clusterKey: key };
      };
      const item = schema.importReviewItem;
      if (kind === 'identity.unmatched') {
        await f.tenant(() =>
          f.sql.insert(schema.importReviewCluster).values({
            id: uuidv7(f.clock),
            orgId: ORG_A,
            runId,
            clusterRevision: 'a'.repeat(64),
            preview: {
              displayName: 'Synthetic target',
              emails: [],
              context: 'source',
              clusterKey: { sourceId, type: 'cg.account', id: '1' },
            },
          }),
        );
      }
      await f.tenant(() =>
        f.sql
          .update(item)
          .set({
            kind,
            defaultValue:
              kind === 'identity.partition'
                ? value(sourceId)
                : kind === 'identity.unmatched'
                  ? 'create'
                  : { action: 'drop' },
            proposal:
              kind === 'identity.partition'
                ? {
                    members: [
                      {
                        displayName: 'Synthetic',
                        emails: [],
                        context: 'source',
                      },
                    ],
                  }
                : kind === 'identity.unmatched'
                  ? {
                      displayName: 'Synthetic source',
                      emails: [],
                      context: 'source',
                      clusterKey: { sourceId, type: 'cg.account', id: '2' },
                    }
                  : {
                      rowName: 'Synthetic',
                      resolution: 'no_account',
                      cellCount: 1,
                      matches: [],
                    },
          })
          .where(and(eq(item.orgId, ORG_A), eq(item.runId, runId))),
      );
      const submit = (target: string, status: number) =>
        f.send(
          'runs/' + runId + '/decisions',
          'POST',
          {
            decisions: [
              {
                reviewItemId: rows[0]?.id,
                value: { kind, value: value(target) },
              },
            ],
          },
          status,
        );
      expect(await submit(id, 404)).toMatchObject({
        type: problemTypeUri('not-found'),
      });
      await submit(VALID_ID, 404);
      await submit(sourceId, 202);
    },
  );

dbTest(
  '1,000 review items page by sort key and ID, filter independently and distinguish changed proposals',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, imports);
    const { rows, runId, secret } = await seedReview(f, 1000);
    const path = 'runs/' + runId + '/review-items';
    const expected = [...rows].sort(
      (a, b) => a.sortKey.localeCompare(b.sortKey) || a.id.localeCompare(b.id),
    );
    type Page = {
      items: { id: string; changedSinceDecision: boolean }[];
      nextCursor: string | null;
      reviewRevision: string;
    };
    const items: Page['items'] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const page: Page = await f.send(
        path + '?limit=200' + (cursor ? '&cursor=' + cursor : ''),
      );
      expectNoCanaries(page, [secret]);
      expect(page.reviewRevision).toBe(runId);
      expect(page.items).toHaveLength(200);
      items.push(...page.items);
      cursor = page.nextCursor;
    }
    expect(cursor).toBeNull();
    expect(items.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    const changed = items.filter((row) => row.changedSinceDecision);
    expect(changed.map((row) => row.id)).toEqual([rows[0]?.id]);
    expect(changed[0]).not.toHaveProperty('decidedValue');
    for (const filter of [
      'kind=fake.identity',
      'status=pending',
      'kind=fake.identity&status=pending',
    ]) {
      const page = await f.send<Page>(path + '?limit=200&' + filter);
      expect(page.items.map((row) => row.id)).toEqual(
        expected
          .filter(
            (row) =>
              (!filter.includes('kind=') || row.kind === 'fake.identity') &&
              (!filter.includes('status=') || row.status === 'pending'),
          )
          .slice(0, 200)
          .map((row) => row.id),
      );
    }
    await f.send(path + '?limit=201', 'GET', undefined, 422);
    await f.send(path + '?kind=identity.unmatched', 'GET', undefined, 422);
    await f.send(path + '?cursor=invalid', 'GET', undefined, 422);
    await f.send(path + '?cursor=' + VALID_ID, 'GET', undefined, 404);
    await f.send('runs/' + VALID_ID + '/review-items', 'GET', undefined, 404);
    const { importReviewItem: item } = schema;
    await f.tenant(() =>
      f.sql
        .update(item)
        .set({ proposal: { label: 'Synthetic', extra: password } })
        .where(and(eq(item.orgId, ORG_A), eq(item.runId, runId))),
    );
    await f.send(path, 'GET', undefined, 500);
  },
);

dbTest(
  'run pages use a tenant-scoped UUIDv7 cursor, including tied start times',
  async ({ freshDb }) => {
    const { send, start, save, createSource } = await fixture(freshDb);
    await save(await createSource());
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { id } = await start();
      ids.push(id);
      await send('runs/' + id + '/cancel', 'POST', undefined, 202);
    }
    type Page = { items: { id: string }[]; nextCursor: string | null };
    const first = await send<Page>('runs?limit=2');
    expect(first.nextCursor).toBe(first.items[1]?.id);
    const last = await send<Page>(
      'runs?limit=2&cursor=' + String(first.nextCursor),
    );
    expect(last.nextCursor).toBeNull();
    expect([...first.items, ...last.items].map((r) => r.id)).toEqual(
      ids.sort().reverse(),
    );
    expect(first.items[0]).not.toHaveProperty('progress');
    await send('runs?limit=51', 'GET', undefined, 422);
    await send('runs?cursor=invalid', 'GET', undefined, 422);
    await send('runs?cursor=' + VALID_ID, 'GET', undefined, 404);
  },
);

dbTest(
  'rejected batches distinguish a missing item from an invalid choice and enforce both size limits',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, imports);
    const { runId, rows } = await seedReview(f, 1);
    const path = 'runs/' + runId + '/decisions';
    const reviewItemId = rows[0]?.id;
    const wrong = {
      reviewItemId,
      value: { kind: 'fake.classification', value: true },
    };
    const problem = await f.send(path, 'POST', { decisions: [wrong] }, 422);
    expect(problem).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'invalid_value',
      details: { index: 0 },
    });
    for (const [route, body] of [
      [path, { decisions: [wrong] }],
      [path + '/reset', { reviewItemIds: [reviewItemId] }],
    ] as const) {
      expect(
        await f.send(
          route,
          'POST',
          { ...body, expectedReviewRevision: 'invalid' },
          422,
        ),
      ).toMatchObject({
        type: problemTypeUri('validation-failed'),
        errors: [{ pointer: '/body/expectedReviewRevision' }],
      });
    }
    for (const count of [0, 501]) {
      await f.send(
        path,
        'POST',
        { decisions: Array.from({ length: count }, () => wrong) },
        422,
      );
      await f.send(
        path + '/reset',
        'POST',
        { reviewItemIds: Array.from({ length: count }, () => reviewItemId) },
        422,
      );
    }
    await f.send(
      path,
      'POST',
      { decisions: [{ ...wrong, reviewItemId: VALID_ID }] },
      404,
    );
    await f.send(path + '/reset', 'POST', { reviewItemIds: [VALID_ID] }, 404);
    await f.send(
      path + '/reset',
      'POST',
      {
        reviewItemIds: [VALID_ID],
        expectedReviewRevision: VALID_ID,
      },
      404,
    );
    await f.send('runs/' + runId + '/cancel', 'POST', undefined, 202);
    await f.send(path + '/reset', 'POST', { reviewItemIds: [VALID_ID] }, 404);
  },
);

for (const code of [
  'profile_missing',
  'no_sources',
  'org_not_in_evaluation',
  'source_exists',
  'connector_disabled',
  'credentials_missing',
  'source_has_refs',
  'invalid_config',
  'run_active',
  'run_not_reviewable',
  'run_not_cancellable',
  'review_pending',
]) {
  dbTest('import command rejection ' + code, async ({ freshDb }) => {
    const f = await fixture(
      freshDb,
      code === 'connector_disabled' ? defaultImportRegistration() : imports,
    );
    const { db, sql, tenant, send, save, start } = f;
    const reject = async (path: string, method: string, body?: unknown) => {
      expect(
        await send(path, method, body, code === 'invalid_config' ? 422 : 409),
      ).toMatchObject({ type: problemTypeUri('command-rejected'), code });
    };
    if (code === 'profile_missing')
      return reject('sources', 'POST', importSourceBody);
    if (code === 'no_sources') return reject('runs', 'POST', initial);
    if (code === 'org_not_in_evaluation') {
      await seedOrgs(db, { live: [ORG_A] });
      return reject('runs', 'POST', initial);
    }
    if (code === 'review_pending') {
      const { runId } = await seedReview(f, 1);
      return reject('runs/' + runId + '/commit', 'POST');
    }
    const sourceId = await f.createSource();
    if (code === 'source_exists')
      return reject('sources', 'POST', importSourceBody);
    if (code === 'connector_disabled')
      return reject('sources', 'POST', {
        connector: 'monday',
        config: { workspaceId: '1' },
        label: 'Synthetic',
      });
    if (code === 'credentials_missing')
      return reject('sources/' + sourceId + '/check', 'POST');
    if (code === 'source_has_refs') {
      await tenant(() =>
        sql.insert(schema.externalRef).values({
          orgId: ORG_A,
          id: uuidv7(f.clock),
          sourceId,
          externalType: 'fake.person',
          externalId: '1',
          entityType: 'org_person',
          entityId: VALID_ID,
        }),
      );
      return reject('sources/' + sourceId, 'DELETE');
    }
    await save(sourceId);
    if (code === 'invalid_config')
      return reject('sources/' + sourceId, 'PATCH', {
        config: {
          ...importSourceBody.config,
          baseUrl: 'https://elsewhere.choirgenius.com',
        },
      });
    const { id } = await start();
    if (code === 'run_active') return reject('runs', 'POST', initial);
    if (code === 'run_not_reviewable')
      return reject('runs/' + id + '/commit', 'POST');
    await send('runs/' + id + '/cancel', 'POST', undefined, 202);
    return reject('runs/' + id + '/cancel', 'POST');
  });
}
