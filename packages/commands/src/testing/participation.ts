import { ATTENDANCE_POLICY_PRESETS } from '@tactus/domain';
import {
  ORG_A_ATTENDANCE_VALUES,
  ORG_A_AUDITION_STAGES,
  ORG_A_AUDITIONS,
  ORG_A_ENSEMBLES,
  ORG_A_EVENTS,
  ORG_A_EVENT_TYPES,
  ORG_A_LEAVES,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_A_ROSTER_STATES,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
} from '@tactus/test-db/fixtures';
import { administerOrg } from '../permissions/directory.ts';
import {
  decideLeave,
  addAudition,
  editAudition,
  changeAuditionStage,
  manageRsvp,
  markAttendance,
  requestOwnOrManageLeave,
  withdrawOwnOrManageLeave,
} from '../permissions/participation.ts';
import {
  addEvent,
  addProduction,
  editEvent,
  changeEventStatus,
  manageEventOverride,
  editProduction,
  changeProductionState,
  changeRosterState,
  manageSectionOverride,
} from '../permissions/schedule.ts';

export const [lin, alto, tenor, bass] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];

export const winter = ORG_A_PRODUCTIONS.winter;
export const rehearsal = ORG_A_EVENTS.winter.rehearsal4;
const ensembleId = ORG_A_ENSEMBLES.chorus;
const seasonId = ORG_A_SEASONS['2026-27'];
export const request = (orgPersonId: string) => ({
  orgPersonId,
  startsOn: '2027-02-10',
  endsOn: '2027-02-12',
});
export const mark = (orgPersonId: string) => ({
  orgPersonId,
  eventId: rehearsal,
  attendanceValueDefId: ORG_A_ATTENDANCE_VALUES.present,
  source: 'admin',
});
export const rsvp = (orgPersonId: string) => ({
  orgPersonId,
  eventId: rehearsal,
  value: 'yes',
});
export const createEvent = {
  eventTypeId: ORG_A_EVENT_TYPES.rehearsal,
  title: 'Synthetic rehearsal',
  timing: {
    allDay: false,
    startsAt: '2027-02-01T12:00:00Z',
    endsAt: '2027-02-01T14:00:00Z',
  },
};
export const createAudition = {
  orgPersonId: lin,
  ensembleId,
  seasonId,
  auditionStageDefId: ORG_A_AUDITION_STAGES.inquiry,
};

// The registry checks these exact hooks. The command suite executes the same
// rows on fresh fixtures. No denial depends on a prior command succeeding.
export const participationCases = {
  'event_type.create': [
    administerOrg,
    {
      name: 'Sectional',
      color: '#123456',
      tracksAttendance: true,
      defaultWeight: 1,
      defaultInvitationMode: 'rsvp',
    },
  ],
  'event_type.update': [
    administerOrg,
    { eventTypeId: ORG_A_EVENT_TYPES.board, name: 'Committee' },
  ],
  'production.create': [
    addProduction,
    { ensembleId, seasonId, name: 'New production', state: 'proposed' },
  ],
  'production.update': [
    editProduction,
    { productionId: winter, name: 'Renamed production' },
  ],
  'production.transition': [
    changeProductionState,
    { productionId: winter, to: 'completed' },
  ],
  'event.create': [addEvent, { ...createEvent, productionId: winter }],
  'event.update': [
    editEvent,
    { eventId: rehearsal, title: 'Changed rehearsal' },
  ],
  'event.set_status': [
    changeEventStatus,
    { eventId: ORG_A_EVENTS.winter.allDay, status: 'cancelled' },
  ],
  'roster_state_def.create': [
    administerOrg,
    { name: 'Interested', color: '#123456', category: 'candidate' },
  ],
  'roster_state_def.update': [
    administerOrg,
    { rosterStateDefId: ORG_A_ROSTER_STATES.maybe, name: 'Tentative' },
  ],
  'roster.set_state': [
    changeRosterState,
    {
      orgPersonId: bass,
      productionId: winter,
      rosterStateDefId: ORG_A_ROSTER_STATES.yes,
    },
  ],
  'roster.set_event_override': [
    manageEventOverride,
    { orgPersonId: alto, eventId: rehearsal, category: 'off_roster' },
  ],
  'roster.set_section_override': [
    manageSectionOverride,
    { orgPersonId: bass, productionId: winter, sectionId: ORG_A_SECTIONS.b1 },
  ],
  'attendance_value_def.create': [
    administerOrg,
    { name: 'On time', color: '#123456', category: 'present', credit: 1 },
  ],
  'attendance_value_def.update': [
    administerOrg,
    {
      attendanceValueDefId: ORG_A_ATTENDANCE_VALUES.late,
      name: 'Late arrival',
    },
  ],
  'attendance_policy.configure': [
    administerOrg,
    { ...ATTENDANCE_POLICY_PRESETS.cantori, ensembleId },
  ],
  'rsvp.record': [manageRsvp, rsvp(alto)],
  'attendance.record': [
    markAttendance,
    { ...mark(alto), attendanceNote: 'Synthetic note' },
  ],
  'leave.request': [
    requestOwnOrManageLeave,
    { ...request(alto), leaveReason: 'Synthetic reason' },
  ],
  'leave.approve': [decideLeave, { leaveId: ORG_A_LEAVES.tenorRequested }],
  'leave.deny': [decideLeave, { leaveId: ORG_A_LEAVES.tenorRequested }],
  'leave.withdraw': [
    withdrawOwnOrManageLeave,
    { leaveId: ORG_A_LEAVES.linApproved },
  ],
  'audition_stage_def.create': [
    administerOrg,
    { name: 'Callback', category: 'scheduled' },
  ],
  'audition_stage_def.update': [
    administerOrg,
    {
      auditionStageDefId: ORG_A_AUDITION_STAGES.declined,
      name: 'Not selected',
    },
  ],
  'audition.create': [
    addAudition,
    { ...createAudition, auditionNotes: 'Synthetic note' },
  ],
  'audition.update': [
    editAudition,
    { auditionId: ORG_A_AUDITIONS.altoChorus, auditionNotes: null },
  ],
  'audition.set_stage': [
    changeAuditionStage,
    {
      auditionId: ORG_A_AUDITIONS.tenorChorus,
      auditionStageDefId: ORG_A_AUDITION_STAGES.accepted,
    },
  ],
} as const;
