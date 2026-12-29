import { Temporal } from '@tactus/clock';
import { CreateOrgInput } from '@tactus/commands';
import { OrgSlug } from '@tactus/domain';
import { SYNTHETIC_ANCHOR } from './constants.ts';
import { PROFILES, type ProfileKey } from './profiles.ts';
import { GENERATION_STAGES } from './pipeline.ts';
import { createRng, seededUuidv7 } from './random.ts';
import { orgShapeSchema, PRESETS, type OrgShape } from './shape.ts';
import {
  stageContext,
  type GenerationContext,
  type GenerationStage,
} from './stages/context.ts';
import type { SyntheticHandles, SyntheticOrg } from './types.ts';

export interface GenerateOrgOptions {
  seed: string;
  /** A preset's name or a custom shape; `tiny` by default. */
  shape?: OrgShape | keyof typeof PRESETS | ProfileKey;
  /** "Now" in the generated world; `SYNTHETIC_ANCHOR` by default. */
  anchor?: Temporal.Instant;
  /** A UUIDv7 for `org.create`; seeded by default. */
  orgId?: string;
  slug?: string;
  name?: string;
  /** `live` is for tests only; seeding it skips the go-live gates. */
  status?: 'evaluation' | 'live';
}

/**
 * `stages` in topological order of `after`, ties by name. Throws on a cycle or an unknown or
 * repeated name.
 */
export function orderStages(
  stages: readonly GenerationStage[],
): GenerationStage[] {
  const names = new Set(stages.map((s) => s.name));
  if (names.size !== stages.length) {
    throw new Error('two generation stages share a name');
  }
  if (stages.some((s) => s.after.some((name) => !names.has(name)))) {
    throw new Error('a generation stage runs after an unknown stage');
  }
  const ordered: GenerationStage[] = [];
  const done = new Set<string>();
  const rest = [...stages].sort((a, b) => (a.name < b.name ? -1 : 1));
  while (rest.length > 0) {
    const index = rest.findIndex((s) =>
      s.after.every((name) => done.has(name)),
    );
    const [stage] = index < 0 ? [] : rest.splice(index, 1);
    if (!stage) throw new Error('the generation stages have a cycle');
    ordered.push(stage);
    done.add(stage.name);
  }
  return ordered;
}

// A broken pipeline fails when the package loads.
orderStages(GENERATION_STAGES);

/** The plan for one org: a pure, synchronous function of the options. */
export function generateOrg(options: GenerateOrgOptions): SyntheticOrg {
  const { seed, anchor = SYNTHETIC_ANCHOR, status = 'evaluation' } = options;
  const given = options.shape ?? 'tiny';
  const resolved =
    given === 'tiny' || given === 'reference' ? PRESETS[given] : given;
  const profile = typeof resolved === 'string' ? resolved : undefined;
  const shape = orgShapeSchema.parse(
    typeof resolved === 'string' ? PROFILES[resolved].shape : resolved,
  );
  const name =
    options.name ??
    (profile === undefined ? undefined : PROFILES[profile].name);
  const root = createRng(seed);
  const defaultId = seededUuidv7(root.fork('orgId'), anchor.epochMilliseconds);
  const handles: Partial<SyntheticHandles> = {};
  const context: GenerationContext = {
    shape,
    ...(profile === undefined ? {} : { profile }),
    anchor,
    orgId: (
      CreateOrgInput.shape.id.parse(options.orgId) ?? defaultId
    ).toLowerCase(),
    slug: options.slug === undefined ? undefined : OrgSlug.parse(options.slug),
    name:
      name === undefined ? undefined : CreateOrgInput.shape.name.parse(name),
    status,
    rows: {
      person: [],
      org: [],
      orgSettings: [],
      orgPerson: [],
      ensemble: [],
      section: [],
      sectionAssignment: [],
      season: [],
      eventType: [],
      production: [],
      event: [],
      roleAssignment: [],
      policyBinding: [],
      rosterStateDef: [],
      rosterEntry: [],
      rosterEventOverride: [],
      productionSectionOverride: [],
      attendanceValueDef: [],
      rsvp: [],
      attendance: [],
      leave: [],
      personGroup: [],
      groupMembership: [],
      position: [],
      positionHolder: [],
      auditionStageDef: [],
      audition: [],
      mailAllowlistEntry: [],
      capturedMail: [],
      messageTemplate: [],
    },
    handles,
    memberships: [],
  };
  for (const stage of orderStages(GENERATION_STAGES)) {
    stage.generate(stageContext(context, root.fork(stage.name)));
  }
  return {
    seed,
    anchor,
    shape,
    orgId: context.orgId,
    status,
    rows: context.rows,
    // `validateSyntheticOrg()`'s `handles` rule checks that every one is set and meets its definition.
    handles: handles as SyntheticHandles,
  };
}
