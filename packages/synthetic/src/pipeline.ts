// The ordered pipelines (README, "Extending the pipelines").
import { PARTICIPATION_STEPS } from './seed/participation.ts';
import { SEED_STEPS as seedSteps, type SeedStep } from './seed/steps.ts';
import { evaluationStage } from './stages/evaluation.ts';
import { accessStage } from './stages/access.ts';
import { attendanceStage } from './stages/attendance.ts';
import { auditionsStage } from './stages/auditions.ts';
import { definitionsStage } from './stages/definitions.ts';
import { groupsPositionsStage } from './stages/groups-positions.ts';
import { leavesStage } from './stages/leaves.ts';
import { rostersStage } from './stages/rosters.ts';
import { rsvpsStage } from './stages/rsvps.ts';
import type { GenerationStage } from './stages/context.ts';
import { historyStage } from './stages/history.ts';
import { orgStage } from './stages/org.ts';
import { peopleStage } from './stages/people.ts';
import { scheduleStage } from './stages/schedule.ts';
import { structureStage } from './stages/structure.ts';

export const GENERATION_STAGES: readonly GenerationStage[] = [
  orgStage,
  evaluationStage,
  structureStage,
  peopleStage,
  historyStage,
  scheduleStage,
  accessStage,
  definitionsStage,
  auditionsStage,
  groupsPositionsStage,
  rostersStage,
  rsvpsStage,
  leavesStage,
  attendanceStage,
];

export const SEED_STEPS: readonly SeedStep[] = [
  ...seedSteps,
  ...PARTICIPATION_STEPS,
];
