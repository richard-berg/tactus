import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { FixedClock, Temporal } from '@tactus/clock';
import {
  CommandNotFound,
  CommandRejected,
  assertStepThresholds,
  evaluateAttendancePolicy,
  configureAttendancePolicyCommand,
  runCommand,
} from '@tactus/commands';
import { getAttendancePolicy, schema } from '@tactus/db';
import {
  AttendancePolicy,
  AttendancePolicyInput,
  AttendanceConditions,
  AttendanceConditionLeaf,
  MAX_ESCALATION_STEPS,
  AUDIENCE_LIMITS,
  type AttendanceCondition,
  stepFor,
  displayName,
  normalizeAttendancePolicy,
} from '@tactus/domain';
import { and, eq, gt, inArray } from 'drizzle-orm';
import type { AppEnv } from '../context.ts';
import { field } from '../fields.ts';
import {
  createOrgRoute,
  OrgParams,
  ORG_PATH_PREFIX,
  jsonBody,
  okResponses,
} from '../openapi.ts';
import { orgRead, orgWriteContext, requireOrg } from '../org.ts';
import { livePermissions } from '../permissions.ts';
import { PageQuery, page, pageSchema } from '../pagination.ts';

const { ensemble, orgPerson, production } = schema;
const tags = ['attendance'];
const path =
  `${ORG_PATH_PREFIX}ensembles/{ensembleId}/attendance-policy` as const;
const params = OrgParams.extend({ ensembleId: z.uuid() });
const policy = z.object(AttendancePolicy.shape).openapi('AttendancePolicy');

// The picker includes ensembles with no productions and no ladder yet.
export const AttendancePolicyEnsemblesPage = pageSchema(
  z
    .object({
      id: field(z.uuid(), ensemble.id),
      name: field(z.string(), ensemble.name),
      isDefault: field(z.boolean(), ensemble.isDefault),
    })
    .openapi('AttendancePolicyEnsemble'),
).openapi('AttendancePolicyEnsemblesPage');

const list = createOrgRoute({
  method: 'get',
  path: `${ORG_PATH_PREFIX}ensembles`,
  operationId: 'listAttendancePolicyEnsembles',
  tags,
  summary: 'List ensembles for policy configuration',
  request: { params: OrgParams, query: PageQuery },
  responses: okResponses(
    AttendancePolicyEnsemblesPage,
    'Ensembles in the current organization, in ID order.',
  ),
});

const get = createOrgRoute({
  method: 'get',
  path,
  tags,
  operationId: 'getAttendancePolicy',
  summary: 'Read the attendance ladder for an ensemble',
  request: { params },
  responses: okResponses(
    z.object({ policy: z.union([policy, z.null()]) }),
    'Attendance policy, or null if not configured.',
  ),
});

// A threshold-only proposal reuses the active scope and the exact same facts.
// A step is reached if the highest attained position is at or above it.
const threshold = AttendancePolicyInput.shape.steps.element.shape.threshold;
export const AttendanceThresholdPreview = z
  .object({
    asOf: z.iso.datetime(),
    people: z.array(
      z.object({
        id: field(z.uuid(), orgPerson.id),
        displayName: field(
          z.string(),
          orgPerson.givenName,
          orgPerson.preferredName,
          orgPerson.familyName,
        ),
      }),
    ),
    steps: z.array(
      z.object({
        position: z.int().positive(),
        current: threshold.nullable(),
        proposed: threshold.nullable(),
        entered: z.array(z.uuid()),
        exited: z.array(z.uuid()),
      }),
    ),
  })
  .openapi('AttendanceThresholdPreview');

const previewScope = z.strictObject({
  ensembleId: z.uuid().toLowerCase(),
  scope: AttendancePolicyInput.shape.scope,
  windowDays: AttendancePolicyInput.shape.windowDays,
});

// Preserve the recursive contract for generated clients without recursively
// parsing unbounded user input. AttendanceConditions checks complexity first.
const child = z
  .custom<AttendanceCondition>(
    (value) => value !== null && typeof value === 'object',
  )
  .openapi({
    type: 'object',
    allOf: [{ $ref: '#/components/schemas/AttendanceCondition' }],
  });
const condition = z
  .union([
    AttendanceConditionLeaf,
    z.strictObject({
      kind: z.enum(['and', 'or']),
      of: z.array(child).min(1).max(AUDIENCE_LIMITS.maxChildren),
    }),
    z.strictObject({ kind: z.literal('not'), of: child }),
  ])
  .openapi('AttendanceCondition')
  .transform((value, ctx) => {
    const validated = AttendanceConditions.safeParse([value]);
    if (!validated.success || !validated.data[0]) {
      ctx.addIssue({ code: 'custom', message: 'Invalid attendance condition' });
      return z.NEVER;
    }
    return validated.data[0];
  });

const count = z.int().nonnegative();
export const ConditionPreview = z
  .object({
    asOf: z.iso.datetime(),
    entered: count,
    exited: count,
    matched: count,
    // Only disclose individual outcomes to readers of the whole directory.
    people: z.array(
      z.object({
        id: field(z.uuid(), orgPerson.id),
        displayName: field(
          z.string(),
          orgPerson.givenName,
          orgPerson.preferredName,
          orgPerson.familyName,
        ),
        reached: z.boolean(),
        matched: z.boolean(),
        facts: z.array(
          z.object({
            matched: z.boolean(),
            numerator: z.string(),
            denominator: z.string(),
          }),
        ),
      }),
    ),
  })
  .openapi('AttendanceConditionPreview');

const tryCondition = createOrgRoute({
  method: 'post',
  path: `${ORG_PATH_PREFIX}events/{eventId}/attendance-policy/condition-preview`,
  tags,
  operationId: 'previewAttendanceCondition',
  summary:
    'Compare a single rule with an effective attendance step without saving',
  request: {
    params: OrgParams.extend({ eventId: z.uuid() }),
    body: jsonBody(
      z.strictObject({
        expectedScope: previewScope,
        position: z.int().min(1).max(MAX_ESCALATION_STEPS),
        condition,
      }),
    ),
  },
  responses: okResponses(
    ConditionPreview,
    'Step changes and comparison facts in expression order.',
  ),
});

const preview = createOrgRoute({
  method: 'post',
  path: `${ORG_PATH_PREFIX}events/{eventId}/attendance-policy/threshold-preview`,
  tags,
  operationId: 'previewAttendanceThresholds',
  summary: 'Compare thresholds in the current attendance scope without saving',
  request: {
    params: OrgParams.extend({ eventId: z.uuid() }),
    body: jsonBody(
      z.strictObject({
        thresholds: z.array(threshold).max(100),
        expectedScope: previewScope.optional(),
      }),
    ),
  },
  responses: okResponses(
    AttendanceThresholdPreview,
    'Per-position changes in reached steps, as organization person IDs.',
  ),
});

const period = previewScope.omit({ ensembleId: true });
export const AttendanceVersionPreview = AttendanceThresholdPreview.extend({
  currentScope: period,
  proposedScope: period,
}).openapi('AttendanceVersionPreview');

const compareVersion = createOrgRoute({
  method: 'post',
  path: `${ORG_PATH_PREFIX}events/{eventId}/attendance-policy/version-preview`,
  tags,
  'x-tactus-time-travel-read': true,
  operationId: 'previewAttendancePolicyVersion',
  summary:
    'Compare an event’s effective ladder with a recorded version without saving',
  request: {
    params: OrgParams.extend({ eventId: z.uuid() }),
    body: jsonBody(
      z.strictObject({
        expectedScope: previewScope,
        versionId: z.uuid(),
      }),
    ),
  },
  responses: okResponses(
    AttendanceVersionPreview,
    'People entering or leaving each step across the two attendance scopes.',
  ),
});

const put = createOrgRoute({
  method: 'put',
  path,
  tags,
  operationId: 'putAttendancePolicy',
  summary: 'Create or replace an ensemble’s attendance ladder',
  request: {
    params,
    body: jsonBody(
      z
        .strictObject(AttendancePolicyInput.shape)
        .openapi('AttendancePolicyInput'),
    ),
  },
  responses: okResponses(z.object({ policy }), 'Configured attendance policy.'),
});

type PreviewDb = Parameters<typeof evaluateAttendancePolicy>[0];

// The editor sends the saved ensemble period. A grandfathered production
// may legitimately use a different period in the same snapshot.
async function assertSavedScope(
  db: PreviewDb,
  expected: z.infer<typeof previewScope>,
  instant: Temporal.Instant,
) {
  const saved = await getAttendancePolicy(db, expected.ensembleId, { instant });
  if (
    (saved?.scope ?? 'production') !== expected.scope ||
    (saved?.windowDays ?? null) !== expected.windowDays
  )
    throw new CommandRejected('policy_scope_changed');
}

async function previewEvaluation(
  db: PreviewDb,
  ctx: ReturnType<typeof requireOrg>,
  eventId: string,
  expectedScope: z.infer<typeof previewScope> | undefined,
  condition?: AttendanceCondition,
) {
  const clock = new FixedClock(ctx.clock.now());
  const evaluation = await evaluateAttendancePolicy(
    db,
    {
      orgId: ctx.org.id,
      clock,
      timeTravel: ctx.timeTravel,
    },
    {
      anchorEventId: eventId,
      ...(condition ? { conditions: [condition] } : {}),
    },
  );
  // A production can move after the picker loaded. Check the ensemble
  // and the actual scope inside the same snapshot as the evaluated facts.
  if (expectedScope) {
    let ensembleId = evaluation.ladder?.ensembleId;
    if (!ensembleId && evaluation.scope.productionId) {
      const [anchor] = await db
        .select({ ensembleId: production.ensembleId })
        .from(production)
        .where(
          and(
            eq(production.orgId, ctx.org.id),
            eq(production.id, evaluation.scope.productionId),
          ),
        );
      ensembleId = anchor?.ensembleId;
    }
    if (ensembleId !== expectedScope.ensembleId) throw new CommandNotFound();
    await assertSavedScope(db, expectedScope, clock.now());
    // A threshold or condition draft only has meaning within one period.
    if (
      evaluation.scope.kind !== expectedScope.scope ||
      evaluation.scope.windowDays !== expectedScope.windowDays
    )
      throw new CommandRejected('policy_period_mismatch');
  }
  return evaluation;
}

async function previewNames(
  db: PreviewDb,
  orgId: string,
  grants: ReturnType<typeof livePermissions>,
  ids: string[],
) {
  const people: { id: string; displayName: string }[] = [];
  if (
    ids.length &&
    (await grants.can('admin:read')) &&
    (await grants.can('people:read'))
  ) {
    const rows = await db
      .select({
        id: orgPerson.id,
        givenName: orgPerson.givenName,
        preferredName: orgPerson.preferredName,
        familyName: orgPerson.familyName,
      })
      .from(orgPerson)
      .where(and(eq(orgPerson.orgId, orgId), inArray(orgPerson.id, ids)))
      .orderBy(orgPerson.id);
    for (const row of rows)
      people.push({ id: row.id, displayName: displayName(row) });
  }
  return people;
}

type Evaluation = Awaited<ReturnType<typeof previewEvaluation>>;

async function stepChanges(
  db: PreviewDb,
  orgId: string,
  grants: ReturnType<typeof livePermissions>,
  evaluation: Evaluation,
  proposed: readonly { threshold: string }[],
  after: Map<string, number>,
) {
  const current = evaluation.ladder?.steps ?? [];
  const steps = Array.from(
    { length: Math.max(current.length, proposed.length) },
    (_, index) => ({
      position: index + 1,
      current: current[index]?.threshold ?? null,
      proposed: proposed[index]?.threshold ?? null,
      entered: [] as string[],
      exited: [] as string[],
    }),
  );
  // A wider or narrower scope can add or remove people entirely.
  const before = new Map(
    evaluation.people.map((p) => [p.orgPersonId, p.stepPosition ?? 0]),
  );
  const changed = new Set<string>();
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(id) ?? 0;
    const to = after.get(id) ?? 0;
    if (from === to) continue;
    changed.add(id);
    for (const step of steps) {
      if (from < step.position && to >= step.position) step.entered.push(id);
      if (from >= step.position && to < step.position) step.exited.push(id);
    }
  }
  const people = await previewNames(db, orgId, grants, [...changed]);
  return {
    asOf: Temporal.Instant.from(evaluation.asOf).toString(),
    steps,
    people,
  };
}

export function registerAttendancePolicy(app: OpenAPIHono<AppEnv>) {
  app.openapi(list, async (c) => {
    const { org, clock } = requireOrg(c);
    const { cursor, limit } = c.req.valid('query');
    const result = await orgRead(c, 'admin:write', async (db) => {
      const rows = await db
        .select({
          id: ensemble.id,
          name: ensemble.name,
          isDefault: ensemble.isDefault,
        })
        .from(ensemble)
        .where(
          and(
            eq(ensemble.orgId, org.id),
            cursor ? gt(ensemble.id, cursor) : undefined,
          ),
        )
        .orderBy(ensemble.id)
        .limit(limit + 1);
      return page(rows, limit, clock.now().toString());
    });
    return c.json(AttendancePolicyEnsemblesPage.parse(result), 200);
  });

  app.openapi(get, async (c) => {
    const { org, timeTravel } = requireOrg(c);
    const { ensembleId } = c.req.valid('param');
    const result = await orgRead(c, 'attendance:read', async (db) => {
      const [found] = await db
        .select({ id: ensemble.id })
        .from(ensemble)
        .where(and(eq(ensemble.orgId, org.id), eq(ensemble.id, ensembleId)));
      if (!found) throw new CommandNotFound();
      return getAttendancePolicy(db, ensembleId, timeTravel);
    });
    return c.json({ policy: result }, 200);
  });

  app.openapi(tryCondition, async (c) => {
    const ctx = requireOrg(c);
    const { eventId } = c.req.valid('param');
    const { position, condition, expectedScope } = c.req.valid('json');
    const result = await orgRead(c, null, async (db) => {
      const grants = livePermissions(db, ctx);
      await grants.assert('admin:write');
      await grants.assert('attendance:read');
      const evaluation = await previewEvaluation(
        db,
        ctx,
        eventId,
        expectedScope,
        condition,
      );
      let entered = 0,
        exited = 0,
        matched = 0;
      const relevant = new Map<string, (typeof evaluation.people)[number]>();
      for (const person of evaluation.people) {
        const reached = (person.stepPosition ?? 0) >= position;
        const outcome = person.conditions?.results[0];
        if (!outcome) throw new Error('Condition result unavailable.');
        if (outcome.matched) matched++;
        if (!reached && outcome.matched) entered++;
        if (reached && !outcome.matched) exited++;
        if (reached || outcome.matched)
          relevant.set(person.orgPersonId, person);
      }
      const names = await previewNames(db, ctx.org.id, grants, [
        ...relevant.keys(),
      ]);
      const people = names.map((name) => {
        const person = relevant.get(name.id);
        const explanation = person?.conditions;
        const outcome = explanation?.results[0];
        if (!person || !explanation || !outcome)
          throw new Error('Condition details unavailable.');
        return {
          ...name,
          reached: (person.stepPosition ?? 0) >= position,
          matched: outcome.matched,
          facts: outcome.leaves.map((leaf) => {
            const value = explanation.evidence[leaf.evidenceIndex];
            if (!value) throw new Error('Condition evidence unavailable.');
            return {
              matched: leaf.matched,
              numerator: value.numerator,
              denominator: value.denominator,
            };
          }),
        };
      });
      return {
        asOf: Temporal.Instant.from(evaluation.asOf).toString(),
        matched,
        entered,
        exited,
        people,
      };
    });
    return c.json(result, 200);
  });

  app.openapi(preview, async (c) => {
    const ctx = requireOrg(c);
    const { eventId } = c.req.valid('param');
    const { thresholds, expectedScope } = c.req.valid('json');
    const proposed = thresholds.map((threshold, i) => ({
      position: i + 1,
      threshold,
    }));
    const result = await orgRead(c, null, async (db) => {
      const grants = livePermissions(db, ctx);
      await grants.assert('admin:write');
      await grants.assert('attendance:read');
      assertStepThresholds(proposed);
      const evaluation = await previewEvaluation(
        db,
        ctx,
        eventId,
        expectedScope,
      );
      const after = new Map(
        evaluation.people.map((p) => [
          p.orgPersonId,
          stepFor(p.pointsSoFar, proposed) ?? 0,
        ]),
      );
      return stepChanges(db, ctx.org.id, grants, evaluation, proposed, after);
    });
    return c.json(result, 200);
  });

  app.openapi(compareVersion, async (c) => {
    const ctx = requireOrg(c);
    const { eventId } = c.req.valid('param');
    const { expectedScope, versionId } = c.req.valid('json');
    const result = await orgRead(c, null, async (db) => {
      const grants = livePermissions(db, ctx);
      await grants.assert('admin:write');
      await grants.assert('admin:read');
      await grants.assert('attendance:read');
      // Both evaluations use the same instant and repeatable-read snapshot.
      // The alternative is bound to the anchor's own ensemble by the evaluator.
      const clock = new FixedClock(ctx.clock.now());
      const context = { orgId: ctx.org.id, clock, timeTravel: ctx.timeTravel };
      const alternative = await evaluateAttendancePolicy(db, context, {
        anchorEventId: eventId,
        versionId,
      });
      if (alternative.ladder?.ensembleId !== expectedScope.ensembleId)
        throw new CommandNotFound();
      await assertSavedScope(db, expectedScope, clock.now());
      const current = await evaluateAttendancePolicy(db, context, {
        anchorEventId: eventId,
      });
      const after = new Map(
        alternative.people.map((p) => [p.orgPersonId, p.stepPosition ?? 0]),
      );
      const changes = await stepChanges(
        db,
        ctx.org.id,
        grants,
        current,
        alternative.ladder.steps,
        after,
      );
      return {
        ...changes,
        currentScope: {
          scope: current.scope.kind,
          windowDays: current.scope.windowDays,
        },
        proposedScope: {
          scope: alternative.scope.kind,
          windowDays: alternative.scope.windowDays,
        },
      };
    });
    return c.json(result, 200);
  });

  app.openapi(put, async (c) => {
    const ctx = await orgWriteContext(c, 'admin:write');
    const { ensembleId } = c.req.valid('param');
    const input = c.req.valid('json');
    const { ladderId } = await runCommand(
      c.var.pool,
      ctx,
      configureAttendancePolicyCommand,
      { ...input, ensembleId },
    );
    // The command stores the parsed input. A separate post-commit read
    // could return a different admin's concurrent replacement.
    return c.json(
      {
        policy: normalizeAttendancePolicy({
          ...input,
          id: ladderId,
          ensembleId: ensembleId.toLowerCase(),
        }),
      },
      200,
    );
  });
}
