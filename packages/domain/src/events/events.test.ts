import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  assertPayloadShape,
  defineEvent,
  directoryText,
  DomainEventEnvelope,
  domainEventSchema,
  EVENT_SOURCES,
  eventDefinitions,
  eventSchemaOf,
} from './index.ts';

const ID = '01920000-0000-7000-8000-0000000000b1';

describe('the payload rule', () => {
  test('accepts every allowed leaf and wrapper', () => {
    expect(() => {
      assertPayloadShape({
        id: z.uuid(),
        state: z.enum(['a', 'b']),
        kind: z.literal('x'),
        flag: z.boolean(),
        count: z.int(),
        weight: z.number(),
        nothing: z.null(),
        at: z.iso.datetime(),
        on: z.iso.date(),
        name: directoryText(),
        title: directoryText({ max: 50 }).optional(),
        maybe: z.uuid().nullable(),
        nested: z.object({ ids: z.array(z.uuid()), label: directoryText() }),
        list: z.array(z.object({ at: z.iso.datetime().optional() })),
      });
    }).not.toThrow();
  });

  test.each([
    ['a plain string', { note: z.string() }, 'note'],
    ['z.any()', { value: z.any() }, 'value'],
    ['z.unknown()', { value: z.unknown() }, 'value'],
    ['z.record()', { map: z.record(z.string(), z.uuid()) }, 'map'],
    ['a transform', { id: z.uuid().transform((s) => s) }, 'id'],
    ['z.custom()', { thing: z.custom(() => true) }, 'thing'],
    ['an email', { email: z.email() }, 'email'],
    ['a local datetime', { at: z.iso.datetime({ local: true }) }, 'at'],
    ['a default', { name: directoryText().default('x') }, 'name'],
    [
      'a plain string inside an array of objects',
      { items: z.array(z.object({ id: z.uuid(), note: z.string() })) },
      'items[].note',
    ],
    ['a loose object', { o: z.looseObject({ id: z.uuid() }) }, 'o'],
  ])('rejects %s, naming the field path', (_, shape, path) => {
    expect(() => {
      assertPayloadShape(shape);
    }).toThrow(expect.objectContaining({ path }));
  });

  test('a directoryText() schema is only allowed as itself, not as an equal z.string()', () => {
    expect(() => {
      assertPayloadShape({ name: z.string().max(200) });
    }).toThrow(TypeError);
  });
});

describe('defineEvent()', () => {
  test('builds a schema that adds the type and strips unknown keys', () => {
    const added = defineEvent('synthetic.parent_added', {
      parentId: z.uuid(),
      label: directoryText(),
    });
    expect(
      added.schema.parse({
        type: 'synthetic.parent_added',
        parentId: ID,
        label: 'x',
        extra: 'dropped',
      }),
    ).toEqual({ type: 'synthetic.parent_added', parentId: ID, label: 'x' });
  });

  test.each([
    'Synthetic.added',
    'synthetic',
    'synthetic.Added',
    'synthetic.added.twice',
    'synthetic-x.added',
    `synthetic.${'a'.repeat(60)}`,
  ])('rejects the type name %s', (name) => {
    expect(() => defineEvent(name, {})).toThrow(TypeError);
  });

  test('rejects a payload that declares type', () => {
    expect(() =>
      defineEvent('synthetic.added', { type: z.literal('x') }),
    ).toThrow(TypeError);
  });

  test('rejects a payload that breaks the payload rule', () => {
    expect(() => defineEvent('synthetic.added', { note: z.string() })).toThrow(
      expect.objectContaining({ path: 'note' }),
    );
  });
});

describe('the product event union', () => {
  test('has no duplicate types, and accepts an example of each', () => {
    const types = eventDefinitions.map((d) => d.type);
    expect(new Set(types).size).toBe(types.length);
    // One example per definition; each task that adds events adds its examples here.
    const examples: Record<string, object> = {
      'org.created': { orgId: ID },
      'policy_binding.set': { policy: 'login_access' },
      'policy_binding.cleared': { policy: 'directory_listing' },
      'org.updated': { changed: ['name', 'locale'] },
      'org.went_live': { orgId: ID },
      'org_settings.updated': { changed: ['absence_rounding'] },
      'org_person.created': { orgPersonId: ID },
      'org_person.updated': { orgPersonId: ID, changed: ['name', 'custom'] },
      'org_person.linked': {
        orgPersonId: ID,
        personId: ID,
        sharedFields: ['name', 'email'],
      },
      'org_person.sharing_changed': {
        orgPersonId: ID,
        shared: ['phone'],
        unshared: ['email'],
      },
      'org_person.override_cleared': { orgPersonId: ID, fields: ['name'] },
      'org_person.profile_synced': { orgPersonId: ID, changed: ['email'] },
      'org_person.unlinked': { orgPersonId: ID, reason: 'account_deleted' },
      'ensemble.defined': {
        ensembleId: ID,
        name: 'Synthetic Chorus',
        isDefault: true,
        previousDefaultId: null,
      },
      'ensemble.changed': {
        ensembleId: ID,
        changedFields: ['is_default'],
        previousDefaultId: ID,
      },
      'section.defined': {
        sectionId: ID,
        ensembleId: ID,
        name: 'Soprano 1',
        parentSectionId: ID,
      },
      'section.changed': {
        sectionId: ID,
        changedFields: ['color', 'retired_at'],
      },
      'section.assigned': {
        orgPersonId: ID,
        ensembleId: ID,
        fromSectionId: null,
        toSectionId: ID,
        at: '2026-09-01T04:00:00Z',
      },
      'season.defined': {
        seasonId: ID,
        name: '2026-27',
        startsOn: '2026-09-01',
        endsOn: '2027-08-31',
      },
      'season.changed': { seasonId: ID, changedFields: ['ends_on'] },
      'custom_field.defined': { fieldId: ID, entity: 'org_person' },
      'custom_field.updated': {
        fieldId: ID,
        changed: ['label', 'options'],
      },
      'custom_field.retired': { fieldId: ID },
      'event_type.defined': { eventTypeId: ID, name: 'Rehearsal' },
      'event_type.changed': {
        eventTypeId: ID,
        changedFields: ['default_weight'],
      },
      'production.created': {
        productionId: ID,
        ensembleId: ID,
        seasonId: ID,
        name: 'Synthetic Spring Concert',
        state: 'confirmed',
      },
      'production.changed': {
        productionId: ID,
        changedFields: ['name', 'custom'],
      },
      'production.state_changed': {
        productionId: ID,
        from: 'confirmed',
        to: 'polling',
        direction: 'backward',
      },
      'event.created': {
        eventId: ID,
        productionId: null,
        eventTypeId: ID,
        title: 'Synthetic rehearsal',
        startsAt: '2026-11-03T00:00:00Z',
        endsAt: '2026-11-03T02:30:00Z',
        allDay: false,
        status: 'scheduled',
      },
      'event.changed': {
        eventId: ID,
        changedFields: ['starts_at', 'call_at'],
        scheduleChanged: true,
      },
      'event.cancelled': { eventId: ID, productionId: ID, from: 'scheduled' },
      'group.defined': { groupId: ID, name: 'Chorus emails', kind: 'manual' },
      'group.changed': { groupId: ID, changedFields: ['name'] },
      'group.member_added': {
        groupId: ID,
        orgPersonId: ID,
        at: '2026-09-01T04:00:00Z',
      },
      'group.member_removed': {
        groupId: ID,
        orgPersonId: ID,
        at: '2027-09-01T04:00:00Z',
      },
      'position.defined': { positionId: ID, name: 'President' },
      'position.changed': {
        positionId: ID,
        changedFields: ['category', 'max_holders'],
      },
      'position.holder_started': {
        positionId: ID,
        orgPersonId: ID,
        at: '2026-09-01T04:00:00Z',
      },
      'position.holder_ended': {
        positionId: ID,
        orgPersonId: ID,
        at: '2027-09-01T04:00:00Z',
      },
      'role_assignment.granted': {
        roleAssignmentId: ID,
        orgPersonId: ID,
        role: 'section_leader',
        scopeGroupId: ID,
        productionId: null,
        at: '2026-09-01T04:00:00Z',
      },
      'role_assignment.revoked': {
        roleAssignmentId: ID,
        orgPersonId: ID,
        role: 'org_admin',
        at: '2027-09-01T04:00:00Z',
      },
      'attendance_value_def.defined': {
        attendanceValueDefId: ID,
        name: 'Late',
        category: 'partial',
      },
      'attendance_value_def.changed': {
        attendanceValueDefId: ID,
        changedFields: ['credit'],
      },
      'rsvp.changed': {
        orgPersonId: ID,
        eventId: ID,
        from: null,
        to: 'yes',
        source: 'self',
        recordedAt: '2026-10-30T12:00:00Z',
      },
      'rsvp.write_superseded': {
        orgPersonId: ID,
        eventId: ID,
        value: 'no',
        source: 'self',
        recordedAt: '2026-10-29T12:00:00Z',
      },
      'attendance.recorded': {
        orgPersonId: ID,
        eventId: ID,
        from: { attendanceValueDefId: ID, category: 'absent' },
        to: { attendanceValueDefId: ID, category: 'present' },
        source: 'admin',
        recordedAt: '2026-10-30T12:00:00Z',
      },
      'attendance.write_superseded': {
        orgPersonId: ID,
        eventId: ID,
        attendanceValueDefId: ID,
        source: 'leave',
        recordedAt: '2026-10-29T12:00:00Z',
      },
      'attendance_policy.configured': {
        ladderId: ID,
        ensembleId: ID,
        stepCount: 4,
      },
      'pipeline.presets_installed': { keys: ['returners'], groupIds: [ID] },
      'pipeline.sections_changed': { groupIds: [ID] },
      'roster_state_def.defined': {
        rosterStateDefId: ID,
        name: 'Partial',
        category: 'on_roster',
      },
      'roster_state_def.changed': {
        rosterStateDefId: ID,
        changedFields: ['color'],
      },
      'roster_entry.state_changed': {
        orgPersonId: ID,
        productionId: ID,
        from: { rosterStateDefId: ID, category: 'candidate' },
        to: null,
        at: '2026-11-12T00:00:00Z',
      },
      'roster_event_override.changed': {
        orgPersonId: ID,
        eventId: ID,
        productionId: ID,
        from: null,
        to: 'off_roster',
      },
      'production_section_override.changed': {
        orgPersonId: ID,
        productionId: ID,
        fromSectionId: null,
        toSectionId: ID,
      },
      'audition_stage_def.defined': {
        auditionStageDefId: ID,
        name: 'Waitlist',
        category: 'waitlisted',
      },
      'audition_stage_def.changed': {
        auditionStageDefId: ID,
        changedFields: ['name'],
      },
      'audition.created': {
        auditionId: ID,
        orgPersonId: ID,
        ensembleId: ID,
        seasonId: ID,
        sectionId: null,
        stage: { auditionStageDefId: ID, category: 'inquiry' },
      },
      'audition.changed': {
        auditionId: ID,
        changedFields: ['scheduled_at', 'audition_notes'],
      },
      'audition.stage_changed': {
        auditionId: ID,
        orgPersonId: ID,
        from: { auditionStageDefId: ID, category: 'inquiry' },
        to: { auditionStageDefId: ID, category: 'scheduled' },
      },
      'import.profile_saved': { profileId: ID, preset: 'generic' },
      'import.source_created': { sourceId: ID, connector: 'choirgenius' },
      'import.source_updated': { sourceId: ID },
      'import.source_deleted': { sourceId: ID },
      'import.source_credentials_set': { sourceId: ID },
      'import.source_check_requested': { sourceId: ID },
      'import.source_checked': { sourceId: ID, status: 'ok' },
      'import.source_fetched': { sourceId: ID, runId: ID, uploadId: ID },
      'import.run_started': { runId: ID, mode: 'initial' },
      'import.org_wiped': {
        runId: ID,
        purgedTables: 3,
        rowsDeleted: 4,
        eventsDeleted: 5,
        auditDeleted: 6,
        anchors: 1,
      },
      'import.decisions_recorded': { runId: ID, count: 2 },
      'import.run_status_changed': {
        runId: ID,
        from: 'fetching',
        to: 'failed',
        errorCode: 'timeout',
      },
      'import.batch_committed': {
        runId: ID,
        stage: 'people',
        created: 2,
        updated: 1,
        unchanged: 3,
      },
      'import.mapping_recorded': {
        runId: ID,
        pending: 1,
        decided: 2,
        defaulted: 3,
      },
      'leave.requested': { leaveId: ID, orgPersonId: ID, status: 'requested' },
      'leave.approved': {
        leaveId: ID,
        orgPersonId: ID,
        status: 'approved',
        marksWritten: 2,
      },
      'leave.denied': {
        leaveId: ID,
        orgPersonId: ID,
        status: 'denied',
        marksRemoved: 0,
      },
      'leave.withdrawn': {
        leaveId: ID,
        orgPersonId: ID,
        status: 'withdrawn',
        marksRemoved: 2,
      },
      'reminder_preset.installed': {
        preset: 'welcome_new',
        ruleId: ID,
        templateId: ID,
      },
      'reminder_rule.created': { ruleId: ID },
      'reminder_rule.changed': { ruleId: ID },
      'reminder_rule.deleted': { ruleId: ID },
      'reminder_rule.skipped': { ruleId: ID, skipped: 1 },
      'reminder_run.completed': {
        ruleId: ID,
        runId: ID,
        outcome: 'sent',
        recipientCount: 1,
      },
      'notifications.committed': {
        origin: 'report',
        originId: ID,
        runId: ID,
        notificationCount: 1,
        deliveryCount: 1,
      },
      'notification_delivery.finished': { deliveryId: ID, status: 'captured' },
      'report_schedule.created': { scheduleId: ID, kind: 'synthetic' },
      'report_schedule.changed': { scheduleId: ID },
      'report_schedule.deleted': { scheduleId: ID },
      'report_schedule.skipped': { scheduleId: ID, skipped: 1 },
      'report_run.completed': {
        scheduleId: ID,
        runId: ID,
        firesAt: '2026-01-01T10:00:00Z',
        outcome: 'sent',
        recipientCount: 1,
      },
      'message_template.created': { templateId: ID, kind: 'recurring' },
      'message_template.changed': { templateId: ID },
      'message_template.deleted': { templateId: ID },
      'message_template.test_sent': { templateId: null, outcome: 'captured' },
      'group.expression_changed': { groupId: ID, kind: 'expression' },
      'audience.membership_changed': {
        groupId: ID,
        added: [ID],
        removed: [],
      },
      'scheduled_run.replayed': {
        targetKind: 'report_schedule',
        targetId: ID,
        asOf: '2026-03-03T23:30:00Z',
        capturedCount: 1,
      },
      'mail_allowlist_entry.added': { entryId: ID },
      'mail_allowlist_entry.removed': { entryId: ID },
    };
    expect(types).toEqual(Object.keys(examples));
    for (const [type, payload] of Object.entries(examples)) {
      expect(domainEventSchema.safeParse({ type, ...payload }).success).toBe(
        true,
      );
    }
    expect(
      domainEventSchema.safeParse({ type: 'anything.at_all' }).success,
    ).toBe(false);
  });

  test('eventSchemaOf() discriminates on type', () => {
    const a = defineEvent('synthetic.a_happened', { id: z.uuid() });
    const b = defineEvent('synthetic.b_happened', { flag: z.boolean() });
    const schema = eventSchemaOf([a, b]);
    expect(schema.parse({ type: 'synthetic.b_happened', flag: true })).toEqual({
      type: 'synthetic.b_happened',
      flag: true,
    });
    expect(
      schema.safeParse({ type: 'synthetic.a_happened', flag: true }).success,
    ).toBe(false);
    expect(
      eventSchemaOf([a]).parse({ type: 'synthetic.a_happened', id: ID }),
    ).toEqual({ type: 'synthetic.a_happened', id: ID });
  });
});

test('EVENT_SOURCES is the amended ADR-022 list (C3)', () => {
  expect(EVENT_SOURCES).toEqual([
    'admin',
    'self',
    'rsvp',
    'form',
    'automation',
    'import',
    'system',
  ]);
});

test('DomainEventEnvelope parses a stored row', () => {
  expect(
    DomainEventEnvelope.parse({
      id: ID,
      orgId: ID,
      type: 'synthetic.parent_added',
      payload: { parentId: ID },
      source: 'admin',
      command: 'synthetic.add_parent',
      seq: 1,
      actor: { kind: 'person', id: ID, purpose: null },
      requestId: ID,
      xactId: '1234',
      occurredAt: '2026-10-31T12:34:56.123456+00:00',
    }).xactId,
  ).toBe('1234');
});

test('DomainEventEnvelope parses a system actor with its purpose, and requires the field', () => {
  const row = {
    id: ID,
    orgId: ID,
    type: 'synthetic.parent_added',
    payload: { parentId: ID },
    source: 'system',
    command: 'synthetic.add_parent',
    seq: 1,
    actor: { kind: 'system', id: null, purpose: 'seed.synthetic' },
    requestId: ID,
    xactId: '1234',
    occurredAt: '2026-10-31T12:34:56.123456+00:00',
  };
  expect(DomainEventEnvelope.parse(row).actor).toEqual({
    kind: 'system',
    id: null,
    purpose: 'seed.synthetic',
  });
  expect(
    DomainEventEnvelope.safeParse({ ...row, actor: { kind: 'person', id: ID } })
      .success,
  ).toBe(false);
});
