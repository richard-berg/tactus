import { ATTENDANCE_POLICY_PRESETS } from '@tactus/domain';
import type { schema } from '@tactus/db';

type IdSource<K extends string> = (table: K) => string;

export type RequestBuilder<K extends string = string> = (ids: IdSource<K>) => {
  body?: unknown;
  query?: Record<string, string>;
};

export const importSourceBody = {
  connector: 'choirgenius',
  label: 'Synthetic source',
  config: {
    baseUrl: 'https://example.choirgenius.com',
    historyFrom: '2026-01-01',
  },
} as const;

const renderTemplate: RequestBuilder<keyof typeof schema> = (ids) => ({
  body: {
    template: { id: ids('messageTemplate') },
    orgPersonId: ids('orgPerson'),
    subject: { type: 'event', id: ids('event') },
  },
});
const content = {
  name: 'Another reminder',
  subject: 'Reminder',
  body: '{{ event.title }}',
};

export const REQUEST_BUILDERS: Readonly<
  Record<string, RequestBuilder<keyof typeof schema>>
> = {
  listEvents: () => ({
    query: { from: '2026-09-01T00:00:00Z', to: '2027-09-01T00:00:00Z' },
  }),
  listPeople: () => ({ query: { limit: '5' } }),
  configureAttendancePolicyVersion: () => ({
    body: ATTENDANCE_POLICY_PRESETS.cantori,
  }),
  putImportProfile: () => ({ body: { preset: 'generic' } }),
  createImportSource: () => ({ body: importSourceBody }),
  updateImportSource: () => ({ body: { label: 'Edited synthetic source' } }),
  putImportSourceCredentials: () => ({
    body: { username: 'synthetic', password: 'synthetic-password' },
  }),
  startImportRun: () => ({ body: { mode: 'initial', autoCommit: false } }),
  listImportRuns: (id) => ({ query: { cursor: id('importRun') } }),
  listImportReviewItems: (id) => ({
    query: { cursor: id('importReviewItem') },
  }),
  listImportReviewClusters: (id) => ({
    query: { cursor: id('importReviewCluster') },
  }),
  recordImportDecisions: (id) => ({
    body: {
      decisions: [
        {
          reviewItemId: id('importReviewItem'),
          value: { kind: 'identity.unmatched', value: 'skip' },
        },
      ],
    },
  }),
  resetImportDecisions: (id) => ({
    body: { reviewItemIds: [id('importReviewItem')] },
  }),
  previewAttendancePolicyVersion: (id) => ({
    body: {
      versionId: id('attendancePolicyVersion'),
      expectedScope: {
        ensembleId: id('ensemble'),
        scope: 'production',
        windowDays: null,
      },
    },
  }),
  previewAttendanceCondition: (id) => ({
    body: {
      position: 1,
      expectedScope: {
        ensembleId: id('ensemble'),
        scope: 'production',
        windowDays: null,
      },
      condition: { kind: 'absencePoints', op: 'gte', n: '2' },
    },
  }),
  previewAttendanceThresholds: () => ({ body: { thresholds: ['2', '3'] } }),
  putAttendancePolicy: () => ({ body: ATTENDANCE_POLICY_PRESETS.cantori }),
  installReminderPreset: (ids) => ({
    body: {
      preset: 'unanswered_rsvp_nag',
      overrides: { replyToPositionId: ids('position') },
    },
  }),
  installPipelinePresets: () => ({ body: {} }),
  setPipelineSections: (ids) => ({
    body: { sections: [{ groupId: ids('personGroup'), emphasis: 'action' }] },
  }),
  createReminderRule: (ids) => ({
    body: reminderBody(
      ids('messageTemplate'),
      ids('orgPerson'),
      'Second reminder',
    ),
  }),
  updateReminderRule: (ids) => ({
    body: reminderBody(
      ids('messageTemplate'),
      ids('orgPerson'),
      'Changed reminder',
    ),
  }),
  replayScheduledRun: (ids) => ({
    body: {
      target: { kind: 'report_schedule', id: ids('reportSchedule') },
      asOf: '2026-03-03T23:30:00Z',
    },
  }),
  createReportSchedule: (ids) => ({
    body: reportBody(ids('position'), 'Second'),
  }),
  updateReportSchedule: (ids) => ({
    body: reportBody(ids('position'), 'Changed'),
  }),
  createMessageTemplate: () => ({
    body: { ...content, kind: 'event_relative' },
  }),
  updateMessageTemplate: () => ({ body: content }),
  previewMessageTemplate: renderTemplate,
  testSendMessageTemplate: renderTemplate,
  addMailAllowlistEntry: () => ({
    body: { address: 'cross-tenant@example.test' },
  }),
};

export function reportBody(positionId: string, name: string) {
  return {
    name,
    kind: 'rsvp_list',
    cadence: { weekdays: [2], time: '07:30' },
    recipients: [{ kind: 'position', positionId }],
  };
}

export function reminderBody(
  templateId: string,
  orgPersonId: string,
  name: string,
) {
  return {
    name,
    templateId,
    trigger: { kind: 'event_relative', offsetMinutes: -60, eventTypeIds: null },
    audience: { version: 1, root: { kind: 'people', ids: [orgPersonId] } },
  };
}
