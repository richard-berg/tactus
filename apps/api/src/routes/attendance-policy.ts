import { z, type OpenAPIHono } from '@hono/zod-openapi';
import { Temporal } from '@tactus/clock';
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
        expectedScope: z
          .strictObject({
            ensembleId: z.uuid().toLowerCase(),
            scope: AttendancePolicyInput.shape.scope,
            windowDays: AttendancePolicyInput.shape.windowDays,
          })
          .optional(),
      }),
    ),
  },
  responses: okResponses(
    AttendanceThresholdPreview,
    'Per-position changes in reached steps, as organization person IDs.',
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
      const evaluation = await evaluateAttendancePolicy(
        db,
        {
          orgId: ctx.org.id,
          clock: ctx.clock,
          timeTravel: ctx.timeTravel,
        },
        { anchorEventId: eventId },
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
        if (ensembleId !== expectedScope.ensembleId)
          throw new CommandNotFound();
        if (
          evaluation.scope.kind !== expectedScope.scope ||
          evaluation.scope.windowDays !== expectedScope.windowDays
        )
          throw new CommandRejected('policy_scope_changed');
      }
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
      for (const person of evaluation.people) {
        const before = person.stepPosition ?? 0;
        const after = stepFor(person.pointsSoFar, proposed) ?? 0;
        for (const step of steps) {
          if (before < step.position && after >= step.position)
            step.entered.push(person.orgPersonId);
          if (before >= step.position && after < step.position)
            step.exited.push(person.orgPersonId);
        }
      }
      // Return only changed names under the same org-wide grants required
      // to see the entire directory. Without them the UI shows counts.
      const ids = [
        ...new Set(steps.flatMap((step) => [...step.entered, ...step.exited])),
      ];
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
          .where(
            and(eq(orgPerson.orgId, ctx.org.id), inArray(orgPerson.id, ids)),
          )
          .orderBy(orgPerson.id);
        for (const row of rows)
          people.push({ id: row.id, displayName: displayName(row) });
      }
      return {
        asOf: Temporal.Instant.from(evaluation.asOf).toString(),
        steps,
        people,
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
