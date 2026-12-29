import type { EntityWriter, MapStage } from '../framework/index.ts';
import { identityStage } from '../identity/index.ts';
import { attendanceStage } from './attendance.ts';
import { attendanceWriters, rosterWriters } from './attendance-writers.ts';
import { auditionsStage } from './auditions.ts';
import { auditionWriters } from './audition-writers.ts';
import { peopleProviders, peopleStage } from './people.ts';
import { rostersStage } from './rosters.ts';
import { scheduleStage } from './schedule.ts';
import { scheduleWriters } from './schedule-writers.ts';
import { structureStage } from './structure.ts';
import { taxonomyStage } from './taxonomy.ts';
import { peopleWriters } from './writers.ts';

export {
  peopleProviders,
  peopleStage,
  structureStage,
  taxonomyStage,
  peopleWriters,
  scheduleStage,
  scheduleWriters,
  rostersStage,
  rosterWriters,
  attendanceStage,
  attendanceWriters,
  auditionsStage,
  auditionWriters,
};
export type { PeopleResult, MappedPerson, RosterBoard } from './people.ts';
export type { StructureResult } from './structure.ts';
export type { MappedSeason } from './seasons.ts';
export type { MappedEvent, ScheduleResult } from './schedule.ts';

export const peopleStages: readonly MapStage[] = [
  identityStage(peopleProviders),
  peopleStage,
  structureStage,
  taxonomyStage,
];

/** Pass the stages and their writers together when composing an import worker. */
export const importMapping: {
  readonly stages: readonly MapStage[];
  readonly writers: readonly EntityWriter<unknown>[];
} = {
  stages: [
    ...peopleStages,
    scheduleStage,
    auditionsStage,
    rostersStage,
    attendanceStage,
  ],
  writers: [
    ...peopleWriters,
    ...scheduleWriters,
    ...auditionWriters,
    ...rosterWriters,
    ...attendanceWriters,
  ],
};
