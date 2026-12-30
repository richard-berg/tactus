import * as commands from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema, uuidv7, WIPE_HISTORY_TABLES, WIPE_POLICY } from '@tactus/db';
import { importOrgWiped } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ATTENDANCE_VALUES,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_POSITIONS,
  ORG_B,
  ORG_B_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedAttendance,
  seedCustomFields,
  seedOrgs,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  SYNTHETIC_ROLE_ASSIGNMENTS,
} from '@tactus/test-db/fixtures';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, vi } from 'vitest';
import { fixture, person } from './fixtures/lifecycle.ts';
import {
  fakeClassification,
  fakePeopleStage,
  fakePersonWriter,
} from './framework/testing.ts';
import { defineStage, ImportError, type MapStage } from './index.ts';

const replay = {
  mode: 'replay',
  autoCommit: true,
  wipe: true,
  confirmSlug: 'org-a',
};
const commitJob = {
  actor: systemActor('job.import.commit'),
  source: 'import',
} as const;
const operator = { actor: { kind: 'person', id: SYNTHETIC_OPERATOR } } as const;
const { importRun, importReviewItem, externalRef } = schema;

async function setup(freshDb: FreshDb, extraStages: MapStage[] = []) {
  const people = [
    { ...person },
    { id: '2', name: 'Second', email: 'second@example.test' },
    { id: '3', name: 'Third', email: 'third@example.test' },
    { id: '4', name: 'Fourth', email: 'fourth@example.test' },
  ];
  const f = await fixture(freshDb, {
    data: { people, things: [] },
    stages: [fakePeopleStage, ...extraStages],
    writers: [fakePersonWriter],
  });
  const db = drizzle({ client: f.migrator });
  const read = <T>(orgId: string, fn: () => Promise<T>) =>
    asTenant(f.migrator, orgId, fn);
  const run = async (runId: string, orgId: string = ORG_A) => {
    const [row] = await read(orgId, () =>
      db
        .select()
        .from(importRun)
        .where(and(eq(importRun.orgId, orgId), eq(importRun.id, runId))),
    );
    if (!row) throw new Error('Missing synthetic import run');
    return row;
  };
  const items = (runId: string, orgId: string = ORG_A) =>
    read(orgId, () =>
      db
        .select()
        .from(importReviewItem)
        .where(
          and(
            eq(importReviewItem.orgId, orgId),
            eq(importReviewItem.runId, runId),
          ),
        )
        .orderBy(importReviewItem.sortKey),
    );
  async function answer(runId: string, orgId: string = ORG_A) {
    const decisions = (await items(runId, orgId))
      .filter((item) => item.status === 'pending')
      .map(({ id }) => ({ reviewItemId: id, value: true }));
    await f.execute(
      commands.recordImportDecisionsCommand,
      { runId, decisions },
      { orgId },
    );
    await f.drain();
  }
  async function initial(orgId: string = ORG_A) {
    const source = await f.ready(orgId);
    const { runId } = await f.execute(
      commands.startImportRunCommand,
      {
        mode: 'initial',
        autoCommit: true,
      },
      { orgId },
    );
    await f.drain();
    await answer(runId, orgId);
    expect(await run(runId, orgId)).toMatchObject({
      status: 'committed',
      wipe: false,
      wipedAt: null,
      counts: { entities: { org_person: { created: people.length } } },
    });
    // Simulate an earlier snapshot whose scheduled cleanup was interrupted.
    const key =
      'orgs/' + orgId + '/imports/' + runId + '/' + source.sourceId + '/old.gz';
    await f.objects.put(key, new Uint8Array([1]));
    return { ...source, runId, key };
  }
  async function startWipe(autoCommit = true) {
    const { runId } = await f.execute(commands.startImportRunCommand, {
      ...replay,
      autoCommit,
    });
    await f.drain();
    return runId;
  }
  async function queueCommit() {
    const runId = await startWipe(false);
    await f.execute(commands.commitImportRunCommand, { runId });
    return runId;
  }
  const refs = () =>
    read(ORG_A, () =>
      db
        .select()
        .from(externalRef)
        .where(eq(externalRef.orgId, ORG_A))
        .orderBy(externalRef.externalType, externalRef.externalId),
    );
  async function link(externalId: string, personId?: string) {
    const orgPersonId = (await refs()).find(
      (r) => r.externalId === externalId,
    )?.entityId;
    if (!orgPersonId) throw new Error('Missing synthetic person');
    const account =
      personId ??
      (
        await f.execute(
          commands.createPersonCommand,
          { givenName: 'Synthetic account' },
          { ...operator, orgId: null },
        )
      ).personId;
    await f.execute(
      commands.linkOrgPersonCommand,
      { orgPersonId, personId: account, sharedFields: [] },
      operator,
    );
    return orgPersonId;
  }
  async function addAdmin() {
    const orgPersonId = await link('1', PERSON_UNLINKED);
    const { roleAssignmentId } = await f.execute(commands.grantRoleCommand, {
      orgPersonId,
      role: 'org_admin',
    });
    return { orgPersonId, roleAssignmentId };
  }
  // Compare all tenant tables, including the history and kept configuration.
  const state = (orgId: string = ORG_A) =>
    read(orgId, async () => {
      const tables = [...Object.keys(WIPE_POLICY), ...WIPE_HISTORY_TABLES];
      const columns = tables.map(
        (name) => sql`(
      select coalesce(jsonb_agg(t order by t.id), '[]') from public.${sql.identifier(name)} t
      where t.org_id=${orgId}
    ) as ${sql.identifier(name)}`,
      );
      const { rows } = await db.execute<Record<string, { id: string }[]>>(
        sql`select ${sql.join(columns, sql`, `)}`,
      );
      if (!rows[0]) throw new Error('Missing tenant snapshot');
      return rows[0];
    });
  async function expectPreserved(before: Awaited<ReturnType<typeof state>>) {
    const after = await state();
    for (const [table, rows] of Object.entries(before)) {
      // Only the lifecycle and its history may advance during a failed run.
      if (table === 'import_run') continue;
      if (table === 'domain_event' || table === 'audit_log')
        expect(after[table], table).toEqual(expect.arrayContaining(rows));
      else expect(after[table], table).toEqual(rows);
    }
  }
  async function expectLockout(runId: string, previousKey: string) {
    const before = await state();
    await expect(
      f.execute(commands.wipeForRunCommand, { runId }, commitJob),
    ).rejects.toMatchObject({ code: 'wipe_would_lock_out' });
    expect(await state()).toEqual(before);
    await f.drain();
    expect(await run(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'commit_conflict',
      wipedAt: null,
    });
    await expectPreserved(before);
    expect(f.objects.keys()).toContain(previousKey);
  }
  return {
    ...f,
    people,
    state,
    expectPreserved,
    expectLockout,
    initial,
    startWipe,
    queueCommit,
    run,
    refs,
    items,
    answer,
    link,
    addAdmin,
  };
}

dbTest(
  'invariant 15: a wipe requires evaluation, replay, a committed predecessor, the exact slug and the wall clock',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const start = commands.startImportRunCommand;
    for (const confirmSlug of [undefined, 'org-b', 'ORG-A', 'org-a ']) {
      await expect(
        f.execute(start, { ...replay, confirmSlug }),
      ).rejects.toMatchObject({
        code: 'confirm_mismatch',
        status: 422,
      });
    }
    await expect(
      f.execute(start, { ...replay, mode: 'initial' }),
    ).rejects.toMatchObject({
      code: 'invalid_input',
      issues: [{ path: ['mode'] }],
    });
    await expect(
      f.execute(start, replay, { timeTravel: { instant: SYNTHETIC_NOW } }),
    ).rejects.toBeInstanceOf(commands.TimeTravelActiveError);
    await f.initial(ORG_B);
    await f.ready();
    await expect(f.execute(start, replay)).rejects.toMatchObject({
      code: 'nothing_to_replay',
    });
    await seedOrgs(f.migrator, { live: [ORG_A] });
    await expect(f.execute(start, replay)).rejects.toMatchObject({
      code: 'org_not_in_evaluation',
    });
    expect(await f.query('select id from import_run')).toEqual([]);
  },
);

dbTest(
  'a first import that commits a batch and then fails requires a confirmed wipe to retry',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const { sourceId } = await f.ready();
    const { runId } = await f.start();
    await f.drain();
    await f.answer(runId);
    await f.execute(commands.commitImportRunCommand, { runId });
    await f.execute(
      commands.commitBatchCommand,
      {
        runId: runId.toUpperCase(),
        writes: [
          commands.compileImportWriters([fakePersonWriter])(
            fakePeopleStage.name,
            {
              op: fakePersonWriter.op,
              key: { sourceId, type: 'fake.person', id: person.id },
              input: person,
            },
          ),
        ],
      },
      { actor: systemActor('import.commit'), source: 'import' },
    );
    await f.execute(
      commands.setImportRunStatusCommand,
      { runId, to: 'failed', errorCode: 'commit_conflict' },
      commitJob,
    );
    const before = await f.refs();
    expect(before).toHaveLength(1);
    expect(await f.run(runId)).toMatchObject({ status: 'failed' });
    await expect(f.start()).rejects.toMatchObject({ code: 'wipe_required' });
    await expect(
      f.execute(commands.startImportRunCommand, {
        ...replay,
        confirmSlug: 'org-b',
      }),
    ).rejects.toMatchObject({ code: 'confirm_mismatch' });
    expect(await f.refs()).toEqual(before);

    const next = await f.startWipe();
    expect(await f.run(next)).toMatchObject({
      status: 'committed',
      wipe: true,
      wipedAt: SYNTHETIC_NOW,
    });
    const refs = await f.refs();
    expect(
      refs.filter((ref) => ref.personPrimary).map((ref) => ref.externalId),
    ).toEqual(f.people.map(({ id }) => id));
    expect(refs.map((ref) => ref.entityId)).not.toContain(before[0]?.entityId);
    expect(refs.every((ref) => ref.createdInRunId === next)).toBe(true);
    expect(await f.run(runId)).toMatchObject({ status: 'failed' });
  },
);

dbTest(
  'invariant 15: a go-live after commit is queued blocks the wipe and preserves earlier snapshots',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const earlier = await f.initial();
    const runId = await f.queueCommit();
    await f.execute(commands.makeGoLiveCommand({ gates: [] }), {
      confirmSlug: replay.confirmSlug,
    });
    const before = await f.state();
    await f.drain();
    expect(await f.run(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'commit_conflict',
      wipedAt: null,
    });
    await f.expectPreserved(before);
    expect(f.objects.keys()).toContain(earlier.key);
  },
);

dbTest(
  'all failed fetch attempts leave the previous import, history and snapshots intact',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const earlier = await f.initial();
    const before = await f.state();
    const fetch = vi
      .spyOn(f.connector, 'fetch')
      .mockRejectedValue(new ImportError('unreachable', { retryable: true }));
    const runId = await f.startWipe();
    await f.drain();
    await f.drain();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await f.run(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'unreachable',
      wipedAt: null,
    });
    await f.expectPreserved(before);
    expect(f.objects.keys()).toContain(earlier.key);
  },
);

dbTest(
  'invariant 56: unchanged replay keeps only linked, active org-wide admins, their roles and refs, login access and import settings',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await seedAttendance(f.migrator);
    const previous = await f.initial();
    const other = await f.initial(ORG_B);
    const { orgPersonId, roleAssignmentId } = await f.addAdmin();
    // This grant still qualifies. The original admin's grant stays open.
    await f.execute(commands.revokeRoleCommand, {
      roleAssignmentId,
      at: SYNTHETIC_NOW.add({ hours: 1 }).toString(),
    });
    const member = await f.link('2');
    // The product also rejects scoped administrator assignments at grant time.
    await expect(
      f.execute(commands.grantRoleCommand, {
        orgPersonId: member,
        role: 'org_admin',
        scopeGroupId: ORG_A_GROUPS.board,
      }),
    ).rejects.toMatchObject({ code: 'invalid_role_scope' });
    await f.execute(commands.grantRoleCommand, {
      orgPersonId: member,
      role: 'section_leader',
      scopeGroupId: ORG_A_GROUPS.board,
    });
    const expired = await f.execute(commands.grantRoleCommand, {
      orgPersonId: await f.link('3'),
      role: 'org_admin',
      at: SYNTHETIC_NOW.subtract({ seconds: 2 }).toString(),
    });
    await f.execute(commands.revokeRoleCommand, {
      roleAssignmentId: expired.roleAssignmentId,
      at: SYNTHETIC_NOW.subtract({ seconds: 1 }).toString(),
    });
    const old = await f.refs();
    await f.execute(commands.grantRoleCommand, {
      orgPersonId: old.find((r) => r.externalId === '4')?.entityId,
      role: 'org_admin',
    });
    await f.execute(commands.updateOrgSettingsCommand, {
      helpPositionId: ORG_A_POSITIONS.president,
      leaveAttendanceValueId: ORG_A_ATTENDANCE_VALUES.excused,
    });
    const before = await f.state();
    const otherBefore = await f.state(ORG_B);
    const history = () =>
      f.query(
        "select id from audit_log where table_name in ('org_person','external_ref','role_assignment','domain_event')",
      );
    const oldAudit = await history();
    const runId = await f.startWipe();
    const row = await f.run(runId);
    expect(row).toMatchObject({
      status: 'committed',
      wipe: true,
      startedBy: PERSON_LINKED,
      orgName: 'Synthetic Org A',
      timeZone: 'America/New_York',
      counts: {
        entities: { org_person: { created: 3, unchanged: 1 } },
        reviews: { 'fake.identity': { decided: 4, pending: 0 } },
      },
    });
    expect(row.wipedAt?.toString()).toBe(SYNTHETIC_NOW.toString());
    expect(await f.run(previous.runId)).toMatchObject({ status: 'committed' });
    const after = await f.state();
    for (const table of [
      'import_profile',
      'import_source',
      'import_decision',
      'policy_binding',
    ])
      expect(after[table], table).toEqual(before[table]);
    expect(await f.query('select secret_ref from import_source')).toEqual([
      { secret_ref: previous.secretRef },
    ]);
    expect(after.org_settings).toMatchObject([
      {
        id: ORG_A,
        help_position_id: null,
        leave_attendance_value_id: null,
        absence_rounding: 'floor',
      },
    ]);
    expect(after.org_person).toHaveLength(5);
    expect(after.org_person).toContainEqual(
      expect.objectContaining({ id: orgPersonId, person_id: PERSON_UNLINKED }),
    );
    expect(after.role_assignment).toContainEqual(
      expect.objectContaining({
        id: roleAssignmentId,
        org_person_id: orgPersonId,
        role: 'org_admin',
      }),
    );
    expect(after.role_assignment).toContainEqual(
      before.role_assignment?.find((row) => row.id === roleAssignmentId),
    );
    expect(
      await f.query(
        "select count(*)::int as n from role_assignment where role='org_admin'",
      ),
    ).toEqual([{ n: 2 }]);
    const next = await f.refs();
    expect(next).toHaveLength(8);
    for (const [index, ref] of old.entries()) {
      const current = next[index];
      const alias = ref.externalType === 'fake.person_alias';
      expect(ref).toMatchObject({
        createdInRunId: previous.runId,
        createdAsAlias: alias,
        personPrimary: !alias,
      });
      if (ref.entityId === orgPersonId) expect(current).toEqual(ref);
      else {
        expect(current).toMatchObject({
          externalType: ref.externalType,
          externalId: ref.externalId,
          sourceId: ref.sourceId,
          createdInRunId: runId,
          createdAsAlias: alias,
          personPrimary: !alias,
        });
        expect(current?.entityId).not.toEqual(ref.entityId);
        expect(current?.id).not.toEqual(ref.id);
        expect(after.org_person).not.toContainEqual(
          expect.objectContaining({ id: ref.entityId }),
        );
      }
    }
    const newHistory = await history();
    expect(newHistory.length).toBeGreaterThan(0);
    const oldIds = new Set(
      [...oldAudit, ...(before.domain_event ?? [])].map((r) => r.id),
    );
    for (const entry of [...newHistory, ...(after.domain_event ?? [])])
      expect(oldIds.has(entry.id)).toBe(false);
    expect(
      await f.query(
        "select row_id from audit_log where table_name='org_person' and actor_purpose='import.commit'",
      ),
    ).toHaveLength(3);
    expect(
      await f.query(
        "select id from domain_event where type='org_person.created'",
      ),
    ).toHaveLength(3);
    const wipes = await f.query(
      "select source, actor_kind, actor_purpose, payload from domain_event where type='import.org_wiped'",
    );
    expect(wipes).toMatchObject([
      {
        source: 'import',
        actor_kind: 'system',
        actor_purpose: 'job.import.commit',
        payload: {
          runId,
          anchors: 2,
          purgedTables: Object.values(WIPE_POLICY).filter((v) => v === 'purge')
            .length,
        },
      },
    ]);
    const counts = importOrgWiped.schema
      .omit({ type: true })
      .strict()
      .parse(wipes[0]?.payload);
    expect(counts.rowsDeleted).toBeGreaterThanOrEqual(old.length - 2);
    expect(counts.eventsDeleted).toBeGreaterThanOrEqual(
      before.domain_event?.length ?? 0,
    );
    expect(counts.auditDeleted).toBeGreaterThanOrEqual(oldAudit.length);
    expect(await f.state(ORG_B)).toEqual(otherBefore);
    expect(f.objects.keys()).toEqual([other.key]);
  },
);

dbTest(
  'each wipe keeps just its original start event and the run audit, even when all timestamps tie',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    let previous = (await f.initial()).runId;
    await f.initial(ORG_B);
    const other = await f.state(ORG_B);
    // JSON preserves the original microseconds as well as every event field.
    const events = () =>
      f.query(`select id, type, to_jsonb(e) as event from public.domain_event e
        where org_id = public.tactus_org_id() order by xact_id, seq`);
    for (let pass = 0; pass < 2; pass++) {
      const runId = await f.queueCommit();
      const before = await events();
      const starts = before.filter((e) => e.type === 'import.run_started');
      expect(starts).toMatchObject([
        { event: { payload: { runId: previous } } },
        {
          event: {
            command: 'import.start_run',
            source: 'admin',
            actor_kind: 'person',
            actor_id: PERSON_LINKED,
            request_id: f.ctx.requestId,
            payload: { runId, mode: 'replay', wipe: true },
          },
        },
      ]);
      // Inspect the transaction before the queued worker remaps or commits.
      await f.execute(commands.wipeForRunCommand, { runId }, commitJob);
      const after = await events();
      expect(after).toHaveLength(2);
      expect(after[0]).toEqual(starts[1]);
      expect(after[1]).toMatchObject({
        type: 'import.org_wiped',
        event: { payload: { runId, eventsDeleted: before.length - 1 } },
      });
      expect(
        await f.query(`select row_id, op from public.audit_log
          where org_id = public.tactus_org_id() and table_name = 'domain_event'`),
      ).toEqual([{ row_id: after[1]?.id, op: 'insert' }]);
      expect(
        await f.query(`select a.row_id from public.audit_log a
          join public.domain_event e on e.org_id = a.org_id and e.xact_id = a.xact_id
          where a.org_id = public.tactus_org_id() and a.table_name = 'import_run'
            and a.op = 'insert' and e.type = 'import.run_started'`),
      ).toEqual([{ row_id: runId }]);
      await f.drain();
      expect(await f.run(runId)).toMatchObject({ status: 'committed' });
      expect(
        (await events()).filter((e) => e.type === 'import.run_started'),
      ).toEqual([starts[1]]);
      expect(await f.state(ORG_B)).toEqual(other);
      previous = runId;
    }
  },
);

for (const fault of ['missing', 'duplicate', 'replaced']) {
  dbTest(
    'a ' + fault + ' start event rolls the wipe back before replay',
    async ({ freshDb }) => {
      const f = await setup(freshDb);
      const earlier = await f.initial();
      const runId = await f.queueCommit();
      if (fault === 'missing') {
        // An ordinary #128 purge still removes every event, even while a
        // confirmed wipe awaits its job. Leave the import_run audit intact.
        const app = await freshDb.app();
        await asTenant(app, ORG_A, () =>
          app.query('select * from public.tactus_purge_org_history($1, $2)', [
            ORG_A,
            ['import_run'],
          ]),
        );
        expect(await f.query('select id from domain_event')).toEqual([]);
      } else {
        // A replacement even copies the original transaction ID. Its insert
        // audit still belongs to a different transaction.
        const e = schema.domainEvent;
        const db = drizzle({ client: f.migrator });
        await asTenant(f.migrator, ORG_A, async () => {
          const where = and(
            eq(e.orgId, ORG_A),
            eq(e.type, 'import.run_started'),
            sql`${e.payload}->>'runId' = ${runId}`,
          );
          const [start] = await db.select().from(e).where(where);
          if (!start) throw new Error('Missing synthetic start event');
          if (fault === 'replaced') await db.delete(e).where(where);
          await db.insert(e).values({
            ...start,
            id: uuidv7(f.ctx.clock),
            xactId:
              fault === 'replaced'
                ? start.xactId
                : sql`pg_current_xact_id()::text::bigint`,
          });
        });
      }
      const before = await f.state();
      await expect(
        f.execute(commands.wipeForRunCommand, { runId }, commitJob),
      ).rejects.toMatchObject({ code: 'commit_conflict' });
      expect(await f.state()).toEqual(before);
      await f.drain();
      expect(await f.run(runId)).toMatchObject({
        status: 'failed',
        errorCode: 'commit_conflict',
        wipedAt: null,
      });
      await f.expectPreserved(before);
      expect(f.objects.keys()).toContain(earlier.key);
    },
  );
}

dbTest(
  'an administrator keeps both keys when absent from a snapshot and is updated in place on return',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.initial();
    const { orgPersonId } = await f.addAdmin();
    const bindings = async () =>
      (await f.refs()).filter((ref) => ref.entityId === orgPersonId);
    const original = await bindings();
    expect(original).toHaveLength(2);
    f.people.shift();
    expect(await f.run(await f.startWipe())).toMatchObject({
      status: 'committed',
      counts: { entities: { org_person: { created: 3, unchanged: 0 } } },
    });
    expect(await bindings()).toEqual(original);
    f.people.unshift(person);
    expect(await f.run(await f.startWipe())).toMatchObject({
      status: 'committed',
      counts: {
        entities: { org_person: { created: 3, unchanged: 1 } },
        reviews: { 'fake.identity': { decided: 4, pending: 0 } },
      },
    });
    expect(await bindings()).toEqual(original);
  },
);

dbTest(
  'invariant 56: anchors lose custom values with their definitions, including sensitive keys and references to purged people',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await seedCustomFields(f.migrator);
    await f.initial();
    const { orgPersonId } = await f.addAdmin();
    const marker = canary('anchor-contact');
    await f.execute(commands.updateOrgPersonCommand, {
      orgPersonId,
      patch: { bio: 'Synthetic administrator' },
      custom: { emergency_contact: marker, buddy: ORG_A_PEOPLE[1]?.id },
    });
    const directoryField = {
      entity: 'org_person',
      key: 'emergency_contact',
      label: 'Directory contact',
      type: 'text',
      dataClass: 'directory',
      visibility: 'members',
      memberEditable: false,
    };
    await f.execute(commands.defineCustomFieldCommand, directoryField, {
      orgId: ORG_B,
    });
    await f.execute(
      commands.updateOrgPersonCommand,
      {
        orgPersonId: ORG_B_PEOPLE[0]?.id,
        custom: { emergency_contact: 'Other synthetic contact' },
      },
      { orgId: ORG_B },
    );
    const other = await f.state(ORG_B);
    const runId = await f.queueCommit();
    const anchors = (await f.state()).org_person?.filter(
      ({ id }) => id === ORG_A_PEOPLE[0]?.id || id === orgPersonId,
    );
    expect(anchors).toHaveLength(2);
    expect(anchors).toContainEqual(
      expect.objectContaining({
        id: orgPersonId,
        custom: { emergency_contact: marker, buddy: ORG_A_PEOPLE[1]?.id },
      }),
    );
    await f.execute(commands.wipeForRunCommand, { runId }, commitJob);
    const wiped = await f.state();
    expect(wiped.org_person).toEqual(
      anchors?.map((row) => ({ ...row, custom: {} })),
    );
    expect(wiped.custom_field_def).toEqual([]);
    expect(wiped.audit_log).not.toContainEqual(
      expect.objectContaining({ table_name: 'org_person' }),
    );
    await f.drain();
    expect(await f.run(runId)).toMatchObject({ status: 'committed' });
    // A new member-visible field must never expose an admins-only value.
    await f.execute(commands.defineCustomFieldCommand, directoryField);
    expect(
      await f.query(
        "select id from org_person where org_id = public.tactus_org_id() and custom ? 'emergency_contact'",
      ),
    ).toEqual([]);
    expectNoCanaries([wiped, await f.state(), f.logs.text()], [marker]);
    expect(await f.state(ORG_B)).toEqual(other);
  },
);

for (const successor of ['scheduled', 'unlinked']) {
  dbTest(
    'invariant 56: the wipe refuses a handoff when the only successor is ' +
      successor,
    async ({ freshDb }) => {
      const f = await setup(freshDb);
      const earlier = await f.initial();
      const runId = await f.queueCommit();
      // Both handoffs satisfy role.revoke. Neither successor would survive
      // the wipe, and the immediate handoff leaves no current anchor at all.
      const at =
        successor === 'scheduled'
          ? SYNTHETIC_NOW.add({ hours: 1 }).toString()
          : SYNTHETIC_NOW.toString();
      await f.execute(commands.grantRoleCommand, {
        orgPersonId:
          successor === 'scheduled' ? await f.link('1') : ORG_A_PEOPLE[1]?.id,
        role: 'org_admin',
        at,
      });
      const current = SYNTHETIC_ROLE_ASSIGNMENTS.find(
        (row) => row.orgId === ORG_A && row.role === 'org_admin',
      );
      await f.execute(commands.revokeRoleCommand, {
        roleAssignmentId: current?.id,
        at,
      });
      await f.expectLockout(runId, earlier.key);
    },
  );
}

dbTest(
  'invariant 56: if any administrator would lose login access, the job rolls back the entire wipe',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await seedCustomFields(f.migrator);
    const earlier = await f.initial();
    const { orgPersonId } = await f.addAdmin();
    // The initiator keeps explicit access. The second admin depends on a
    // membership that disappears before replay can restore it.
    await f.execute(commands.setPolicyBindingCommand, {
      policy: 'login_access',
      audience: {
        version: 1,
        root: {
          kind: 'or',
          of: [
            { kind: 'people', ids: [ORG_A_PEOPLE[0]?.id] },
            { kind: 'hasRole', role: 'member' },
          ],
        },
      },
    });
    const canLogIn = () =>
      asTenant(f.migrator, ORG_A, () =>
        commands.hasLoginAccess(drizzle({ client: f.migrator }), {
          orgId: ORG_A,
          orgPersonId,
          at: SYNTHETIC_NOW,
        }),
      );
    expect(await canLogIn()).toBe(true);
    const runId = await f.queueCommit();
    await f.expectLockout(runId, earlier.key);
    expect(await canLogIn()).toBe(true);
  },
);

dbTest(
  'only the commit job can wipe its own confirmed run after every source has fetched',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const previous = await f.initial();
    const runId = await f.startWipe(false);
    const wipe = commands.wipeForRunCommand;
    await expect(f.execute(wipe, { runId }, commitJob)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    await f.execute(commands.commitImportRunCommand, { runId });
    for (const actor of [
      f.ctx.actor,
      operator.actor,
      systemActor('import.commit'),
      systemActor('job.import.map'),
    ])
      await expect(
        f.execute(wipe, { runId }, { ...commitJob, actor }),
      ).rejects.toBeInstanceOf(commands.CommandForbidden);
    await expect(
      f.execute(wipe, { runId }, { ...commitJob, orgId: ORG_B }),
    ).rejects.toBeInstanceOf(commands.CommandNotFound);
    await expect(
      f.execute(wipe, { runId: previous.runId }, commitJob),
    ).rejects.toMatchObject({ code: 'commit_conflict' });
    for (const change of [
      { to: 'awaiting_review' },
      { to: 'committed', counts: { reviews: {}, entities: {} } },
    ]) {
      await expect(
        f.execute(
          commands.setImportRunStatusCommand,
          { runId, ...change },
          commitJob,
        ),
      ).rejects.toMatchObject({ reason: 'invalid_import_transition' });
    }
    const compile = commands.compileImportWriters([fakePersonWriter]);
    await expect(
      f.execute(
        commands.commitBatchCommand,
        {
          runId,
          writes: [
            compile(fakePeopleStage.name, {
              op: fakePersonWriter.op,
              key: {
                sourceId: previous.sourceId,
                type: 'fake.person',
                id: person.id,
              },
              input: person,
            }),
          ],
        },
        { actor: systemActor('import.commit'), source: 'import' },
      ),
    ).rejects.toMatchObject({ code: 'commit_conflict' });
    // A missing publication must fail closed even if the job sees committing.
    await asTenant(f.migrator, ORG_A, () =>
      drizzle({ client: f.migrator })
        .update(importRun)
        .set({ uploads: {} })
        .where(and(eq(importRun.orgId, ORG_A), eq(importRun.id, runId))),
    );
    const before = await f.state();
    await expect(f.execute(wipe, { runId }, commitJob)).rejects.toMatchObject({
      code: 'commit_conflict',
    });
    expect(await f.state()).toEqual(before);
    await f.drain();
    expect(await f.run(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'commit_conflict',
      wipedAt: null,
    });
    await f.expectPreserved(before);
  },
);

dbTest(
  'replay asks only about changed and new people, then reuses their answers on another wipe',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const earlier = await f.initial();
    const old = await f.refs();
    f.people[0] = { ...person, name: 'Changed' };
    f.people.push({ id: '5', name: 'New', email: 'new@example.test' });
    const runId = await f.startWipe(false);
    expect(await f.run(runId)).toMatchObject({
      status: 'awaiting_review',
      wipedAt: null,
    });
    expect(await f.refs()).toEqual(old);
    expect(f.objects.keys()).toContain(earlier.key);
    expect((await f.items(runId)).map((item) => item.status)).toEqual([
      'pending',
      'decided',
      'decided',
      'decided',
      'pending',
    ]);
    await f.answer(runId);
    await f.execute(commands.commitImportRunCommand, { runId });
    await f.drain();
    expect(await f.run(runId)).toMatchObject({ status: 'committed' });
    const saved = await f.query('select * from import_decision order by id');
    expect(saved).toHaveLength(5);
    const again = await f.startWipe();
    expect(await f.run(again)).toMatchObject({
      status: 'committed',
      counts: { reviews: { 'fake.identity': { decided: 5, pending: 0 } } },
    });
    expect(await f.query('select * from import_decision order by id')).toEqual(
      saved,
    );
  },
);

dbTest(
  'the post-wipe map can return to review and resume without erasing new work',
  async ({ freshDb }) => {
    const link = { ...fakeClassification, kind: 'fake.new_link' };
    const stage = defineStage({
      name: 'fake.post_wipe',
      after: [fakePeopleStage.name],
      kinds: [link],
      run(input) {
        const [source] = input.sources;
        if (!source) throw new Error('Missing synthetic source');
        const key = (id: string) => ({
          sourceId: source.id,
          type: 'fake.person',
          id,
        });
        if (input.refs.get(key('1')) && !input.refs.get(key('2'))) {
          input.decide(link, {
            subjectKey: 'link',
            subject: true,
            proposal: { label: 'New link' },
            defaultValue: true,
            blocking: true,
            sortKey: 'link',
          });
        }
        return Promise.resolve({ writes: [] });
      },
    });
    const f = await setup(freshDb, [stage]);
    const previous = await f.initial();
    await f.addAdmin();
    const runId = await f.queueCommit();
    await f.drain();
    const wiped = await f.run(runId);
    expect(wiped.wipedAt?.toString()).toBe(SYNTHETIC_NOW.toString());
    expect(wiped).toMatchObject({
      status: 'awaiting_review',
      counts: { reviews: { 'fake.new_link': { pending: 1 } } },
    });
    expect(f.objects.keys()).not.toContain(previous.key);
    expect(f.objects.keys()).toHaveLength(2);
    expect(await f.refs()).toHaveLength(2);
    await expect(
      f.execute(commands.cancelImportRunCommand, { runId }),
    ).rejects.toMatchObject({ code: 'run_not_cancellable' });
    await f.execute(commands.createGroupCommand, { name: 'After wipe' });
    await f.answer(runId);
    await f.execute(commands.commitImportRunCommand, { runId });
    await expect(
      f.execute(commands.wipeForRunCommand, { runId }, commitJob),
    ).rejects.toMatchObject({ code: 'commit_conflict' });
    await f.drain();
    expect(await f.run(runId)).toMatchObject({ status: 'committed' });
    expect(await f.query('select name from person_group')).toEqual([
      { name: 'After wipe' },
    ]);
    expect(f.objects.keys()).toEqual([]);
  },
);

dbTest(
  'a commit interrupted after the wipe retries snapshot cleanup and finishes without a second wipe',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const earlier = await f.initial();
    const runId = await f.queueCommit();
    vi.spyOn(f.objects, 'deletePrefix').mockRejectedValueOnce(
      new Error('Synthetic storage outage'),
    );
    await f.drain();
    const wiped = await f.run(runId);
    expect(wiped.status).toBe('committing');
    expect(wiped.wipedAt?.toString()).toBe(SYNTHETIC_NOW.toString());
    expect(f.objects.keys()).toContain(earlier.key);
    const events = () =>
      f.query("select id from domain_event where type='import.org_wiped'");
    const first = await events();
    expect(first).toHaveLength(1);
    await f.drain();
    expect(await f.run(runId)).toMatchObject({ status: 'committed' });
    expect(await events()).toEqual(first);
    expect(f.objects.keys()).toEqual([]);
  },
);
