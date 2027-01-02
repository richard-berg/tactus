import { timeContext } from '@tactus/clock';
import {
  runCommand,
  createReportScheduleCommand,
  configureAttendancePolicyCommand,
  createMessageTemplateCommand,
  createReminderRuleCommand,
} from '@tactus/commands';
import { schema, uuidv7 } from '@tactus/db';
import { ATTENDANCE_POLICY_PRESETS } from '@tactus/domain';
import { createMemorySecrets } from '@tactus/secrets/testing';
import {
  generateOrg,
  seedSyntheticOrgs,
  SYNTHETIC_SENSITIVE_PREFIX,
  type SeededOrg,
  type SyntheticTableKey,
} from '@tactus/synthetic';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
  withNow,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { setup, setupWithDb } from '../fixtures/app.ts';
import { signedIn } from '../fixtures/cross-tenant.ts';
import { openApiDocument, specOperations } from '../openapi.ts';
import { crossTenantCases, registry, runCase, type Tenant } from './harness.ts';
import { importSourceBody, reportBody, reminderBody } from './requests.ts';

type ImportTable =
  | 'importProfile'
  | 'importSource'
  | 'importRun'
  | 'importReviewItem'
  | 'importReviewCluster';
type ExtraTable =
  ImportTable | 'reportSchedule' | 'reminderRule' | 'attendancePolicyVersion';

function tenant(
  { orgId, rows }: SeededOrg,
  extra: ReadonlyMap<ExtraTable, string>,
  templateId: string,
): Tenant {
  const org = rows.org[0];
  if (!org) throw new Error('Missing synthetic org');
  const tokens = new Set([
    orgId,
    org.name,
    org.slug,
    ...extra.values(),
    templateId,
  ]);
  const ids = new Map<string, string>(extra);
  for (const [table, records] of Object.entries(rows)) {
    for (const row of records) {
      for (const [key, value] of Object.entries(row)) {
        if ((key === 'id' || key.endsWith('Id')) && typeof value === 'string')
          tokens.add(value);
        if (key === 'id' && typeof value === 'string' && !ids.has(table))
          ids.set(table, value);
      }
    }
  }
  const references = new Map([
    ['originId', rows.capturedMail[0]?.originId ?? ''],
  ]);
  return { orgId, ids, tokens, references };
}

async function seed(freshDb: FreshDb, positiveWrite?: string) {
  const { writer } = createMemorySecrets();
  const fixture = setupWithDb(freshDb, undefined, undefined, {
    notifyMailDomain: 'mail.example.test',
    secretWriter: writer,
  });
  const [a, b] = await seedSyntheticOrgs(fixture.pool, [
    generateOrg({
      seed: 'cross-tenant-a',
      orgId: ORG_A,
      anchor: SYNTHETIC_NOW,
    }),
    generateOrg({
      seed: 'cross-tenant-b',
      orgId: ORG_B,
      anchor: SYNTHETIC_NOW,
    }),
  ]);
  if (!a || !b) throw new Error('Expected two generated orgs');
  const admin = a.rows.orgPerson.find((row) => row.id === a.handles.admin);
  if (!admin?.personId) throw new Error('Missing linked admin');
  // Synthetic contacts deliberately start without a login. Provision only A's admin.
  const db = await freshDb.migrator();
  // The generator doesn't have import history. Seed an actionable review
  // in both tenants, except when a successful write needs an idle profile.
  async function importsFor(org: SeededOrg) {
    const { orgId, handles, rows } = org;
    const startedBy = rows.orgPerson.find(
      (row) => row.id === handles.admin,
    )?.personId;
    if (!startedBy) throw new Error('Missing synthetic import admin');
    const sql = drizzle({ client: db });
    const ids = new Map<ImportTable, string>();
    const next = (table: ImportTable) => {
      const id = uuidv7(fixture.clock);
      ids.set(table, id);
      return id;
    };
    await asTenant(db, orgId, async () => {
      const profileId = next('importProfile');
      await sql
        .insert(schema.importProfile)
        .values({ orgId, id: profileId, preset: 'generic' });
      if (positiveWrite === 'createImportSource') return;
      const sourceId = next('importSource');
      const secretRef = await writer.put({
        orgId,
        name: 'import-' + sourceId,
        value: 'synthetic',
      });
      await sql.insert(schema.importSource).values({
        orgId,
        profileId,
        id: sourceId,
        secretRef,
        ...importSourceBody,
        connectionStatus: 'untested',
      });
      if (
        positiveWrite === 'updateImportSource' ||
        positiveWrite === 'deleteImportSource' ||
        positiveWrite === 'startImportRun'
      )
        return;
      const runId = next('importRun');
      await sql.insert(schema.importRun).values({
        orgId,
        profileId,
        id: runId,
        startedBy,
        startedAt: SYNTHETIC_NOW,
        status: 'awaiting_review',
        mode: 'initial',
        autoCommit: false,
        counts: { entities: {}, reviews: {} },
        progress: { phase: 'awaiting_review', done: 0 },
      });
      await sql.insert(schema.importReviewItem).values({
        orgId,
        runId,
        id: next('importReviewItem'),
        kind: 'identity.unmatched',
        subjectKey: 'synthetic',
        fingerprint: 'a'.repeat(64),
        blocking: false,
        status: 'defaulted',
        defaultValue: 'create',
        sortKey: '1',
        proposal: { displayName: 'Synthetic', emails: [], context: 'source' },
      });
      await sql.insert(schema.importReviewCluster).values({
        orgId,
        runId,
        id: next('importReviewCluster'),
        clusterRevision: 'b'.repeat(64),
        preview: {
          displayName: 'Synthetic',
          emails: [],
          context: 'source',
          clusterKey: { sourceId, type: 'cg.account', id: '1' },
        },
      });
    });
    return ids;
  }
  await withNow(db, () =>
    db.query(
      'update person set login_email = email, email_verified = true where id = $1',
      [admin.personId],
    ),
  );
  async function seedTenant(org: SeededOrg) {
    const person = org.rows.orgPerson.find(
      (row) => row.id === org.handles.admin,
    );
    const position = org.rows.position[0];
    if (!person?.personId || !position)
      throw new Error('Missing report fixture');
    const ctx = {
      ...timeContext(fixture.clock, null),
      orgId: org.orgId,
      actor: { kind: 'person', id: person.personId },
      requestId: SYNTHETIC_REQUEST_ID,
      source: 'admin',
    } as const;
    const row = await runCommand(
      fixture.pool,
      ctx,
      createReportScheduleCommand,
      reportBody(position.id, 'Scheduled'),
      { reports: fixture.deps.reports },
    );
    // Keep the primary fixture template available to the independent DELETE case.
    const { templateId } = await runCommand(
      fixture.pool,
      ctx,
      createMessageTemplateCommand,
      {
        name: 'Scheduled reminder',
        kind: 'event_relative',
        subject: 'Reminder',
        body: '{{ event.title }}',
      },
    );
    const rule = await runCommand(
      fixture.pool,
      ctx,
      createReminderRuleCommand,
      reminderBody(templateId, person.id, 'Scheduled reminder'),
    );
    const extra = new Map<ExtraTable, string>(await importsFor(org));
    const ensemble = org.rows.ensemble[0];
    if (!ensemble) throw new Error('Missing ensemble fixture');
    const { ladderId } = await runCommand(
      fixture.pool,
      ctx,
      configureAttendancePolicyCommand,
      {
        ...ATTENDANCE_POLICY_PRESETS.cantori,
        name: 'Synthetic original ladder',
        ensembleId: ensemble.id,
      },
    );
    const version = await asTenant(
      db,
      org.orgId,
      async () =>
        (
          await db.query<{ id: string }>(
            'select id from attendance_policy_version where org_id=$1 and ladder_id=$2 order by revision desc limit 1',
            [org.orgId, ladderId],
          )
        ).rows[0],
    );
    if (!version) throw new Error('Missing policy version fixture');
    extra.set('attendancePolicyVersion', version.id);
    extra.set('reportSchedule', row.id);
    extra.set('reminderRule', rule.id);
    return tenant(org, extra, templateId);
  }
  const env = {
    ...(await signedIn(fixture, admin.personId, db)),
    a: await seedTenant(a),
    b: await seedTenant(b),
    sensitivePrefix: SYNTHETIC_SENSITIVE_PREFIX,
  };
  return { app: fixture.app, env };
}

const baselineTest = dbTest.extend(
  'baseline',
  { scope: 'file' },
  ({ fileDb }) => seed(fileDb),
);

const doc = openApiDocument(setup().app);
const operations = [...specOperations(doc)];
const cases = crossTenantCases(doc, {
  ...registry,
  resources: registry.resources satisfies Readonly<
    Record<string, SyntheticTableKey | ExtraTable>
  >,
});
const suites = new Set<string>();

afterAll(() => {
  vi.useRealTimers();
});

describe('invariant 2: foreign resources are indistinguishable from missing resources', () => {
  for (const { op } of operations) {
    const id = op.operationId;
    if (!id) throw new Error('Missing operationId');
    describe(id, () => {
      suites.add(id);
      const variants = cases.filter((item) => item.operationId === id);
      if (op['x-tactus-org-scoped'] !== true) {
        test(`${id} has a reviewed exemption`, () => {
          expect(registry.exemptions[id]?.trim()).toBeTruthy();
          expect(variants).toEqual([]);
        });
        return;
      }
      if (!variants.length) throw new Error(`No cases for ${id}`);
      for (const item of variants) {
        const name = `${id} ${item.variant}`;
        const check = async ({
          app,
          env,
        }: Awaited<ReturnType<typeof seed>>) => {
          expect((await runCase(app, item, env)).failures).toEqual([]);
        };
        if (item.variant === 'P' && !['GET', 'HEAD'].includes(item.method)) {
          dbTest(name, async ({ freshDb }) => check(await seed(freshDb, id)));
        } else {
          baselineTest(name, ({ baseline }) => check(baseline));
        }
      }
    });
  }
  test('one suite for every operation in the production document', () => {
    expect(suites.size).toBe(operations.length);
  });
});
