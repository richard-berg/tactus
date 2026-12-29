import type { MapStage } from '../framework/index.ts';
import { identityStage } from '../identity/index.ts';
import { peopleProviders, peopleStage } from './people.ts';
import { structureStage } from './structure.ts';
import { taxonomyStage } from './taxonomy.ts';

export {
  peopleProviders,
  peopleStage,
  type PeopleResult,
  type MappedPerson,
  type RosterBoard,
} from './people.ts';
export { structureStage, type StructureResult } from './structure.ts';
export type { MappedSeason } from './seasons.ts';
export { taxonomyStage } from './taxonomy.ts';
export { peopleWriters } from './writers.ts';
export {
  scheduleStage,
  type MappedEvent,
  type ScheduleResult,
} from './schedule.ts';
export { scheduleWriters } from './schedule-writers.ts';
export { rostersStage } from './rosters.ts';
export { attendanceStage } from './attendance.ts';
export { rosterWriters, attendanceWriters } from './attendance-writers.ts';

export const peopleStages: readonly MapStage[] = [
  identityStage(peopleProviders),
  peopleStage,
  structureStage,
  taxonomyStage,
];
