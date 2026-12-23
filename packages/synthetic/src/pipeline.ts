// The ordered pipelines. #121 appends its stages, seed steps, and validation rules to these lists
// (README, "Extending the pipelines").
import { SEED_STEPS as seedSteps, type SeedStep } from './seed/steps.ts';
import { accessStage } from './stages/access.ts';
import type { GenerationStage } from './stages/context.ts';
import { historyStage } from './stages/history.ts';
import { orgStage } from './stages/org.ts';
import { peopleStage } from './stages/people.ts';
import { scheduleStage } from './stages/schedule.ts';
import { structureStage } from './stages/structure.ts';

export const GENERATION_STAGES: readonly GenerationStage[] = [
  orgStage,
  structureStage,
  peopleStage,
  historyStage,
  scheduleStage,
  accessStage,
];

export const SEED_STEPS: readonly SeedStep[] = seedSteps;
