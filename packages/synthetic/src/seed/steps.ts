// This package's seed steps: the plan, played through the product commands' tx-level operations.
// Inputs go through the product schemas, as the commands would parse them.
import { Temporal } from '@tactus/clock';
import { createOrgMailer } from '@tactus/mail';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  addMailAllowlistEntry,
  AddMailAllowlistEntryInput,
  createMessageTemplate,
  CreateMessageTemplateInput,
  createEnsemble,
  createEvent,
  createEventType,
  createOrg,
  createOrgPerson,
  createPerson,
  createProduction,
  createSeason,
  createSection,
  goLive,
  grantRole,
  linkPerson,
  CreateOrgInput,
  CreateOrgPersonInput,
  recordSectionHistory,
  revokeRole,
  setEventStatus,
  setPolicyBinding,
  SetPolicyBindingInput,
  transitionProduction,
  updateOrgSettings,
  type CommandTx,
  type HandlerContext,
} from '@tactus/commands';
import { schema, uuidv7 } from '@tactus/db';
import { evaluationMail } from '../stages/evaluation.ts';
import {
  CreateEnsembleInput,
  CreateEventInput,
  CreateEventTypeInput,
  CreateProductionInput,
  CreateSeasonInput,
  CreateSectionInput,
  GrantRoleInput,
  ProfileFields,
  SHARED_PROFILE_FIELDS,
  type EventStatus,
  type ProductionState,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import type { SyntheticOrg, SyntheticRows } from '../types.ts';
import { deriveContext } from './derive.ts';
import type { IdMap } from './ids.ts';

export interface SeedStep {
  readonly name: string;
  /**
   * Steps run in ascending order, in one transaction. Up to 20 they run outside the org's tenant
   * (the org doesn't exist yet); above 20, inside `tx.forOrg(orgId)`.
   */
  readonly order: number;
  run(
    tx: CommandTx,
    ctx: HandlerContext,
    plan: SyntheticOrg,
    ids: IdMap,
  ): Promise<void>;
}

/** `row`'s values that aren't NULL, for inputs whose fields are optional. */
function present(row: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null),
  );
}

const profileInput = (
  row: SyntheticRows['person' | 'orgPerson'][number],
): Record<string, unknown> =>
  present({
    ...Object.fromEntries(
      Object.keys(ProfileFields.shape).map((key) => [
        key,
        row[key as keyof ProfileFields],
      ]),
    ),
    birthday: row.birthday?.toString() ?? null,
  });

export const SEED_STEPS: readonly SeedStep[] = [
  {
    name: 'persons',
    order: 10,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.person) {
        const input = ProfileFields.parse(profileInput(row));
        ids.set(row.id, (await createPerson(tx, ctx, input)).personId);
      }
    },
  },
  {
    name: 'org',
    order: 20,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.org) {
        const input = CreateOrgInput.parse({
          id: row.id,
          slug: row.slug,
          name: row.name,
          timeZone: row.timeZone,
          locale: row.locale,
          homeRegion: row.homeRegion,
        });
        ids.set(row.id, (await createOrg(tx, ctx, input)).orgId);
      }
    },
  },
  {
    name: 'settings',
    order: 30,
    async run(tx, ctx) {
      await updateOrgSettings(tx, ctx, {
        rsvpPartialEnabled: true,
        absenceRounding: 'floor',
      });
    },
  },
  {
    name: 'structure',
    order: 40,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.ensemble) {
        const input = CreateEnsembleInput.parse({
          name: row.name,
          isDefault: row.isDefault,
        });
        ids.set(row.id, (await createEnsemble(tx, ctx, input)).ensembleId);
      }
      // Parents come before their leaves in the plan.
      for (const row of plan.rows.section) {
        const input = CreateSectionInput.parse({
          ...present({
            name: row.name,
            abbreviation: row.abbreviation,
            color: row.color,
            sortOrder: row.sortOrder,
          }),
          ensembleId: ids.get(row.ensembleId),
          ...(row.parentSectionId === null
            ? {}
            : { parentSectionId: ids.get(row.parentSectionId) }),
        });
        ids.set(row.id, (await createSection(tx, ctx, input)).sectionId);
      }
      for (const row of plan.rows.season) {
        const input = CreateSeasonInput.parse({
          name: row.name,
          startsOn: row.startsOn.toString(),
          endsOn: row.endsOn.toString(),
        });
        ids.set(row.id, (await createSeason(tx, ctx, input)).seasonId);
      }
    },
  },
  {
    name: 'eventTypes',
    order: 50,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.eventType) {
        const input = CreateEventTypeInput.parse({
          name: row.name,
          color: row.color,
          tracksAttendance: row.tracksAttendance,
          defaultWeight: row.defaultWeight,
          defaultInvitationMode: row.defaultInvitationMode,
        });
        ids.set(row.id, (await createEventType(tx, ctx, input)).eventTypeId);
      }
    },
  },
  {
    name: 'orgPeople',
    order: 60,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.orgPerson) {
        const input = CreateOrgPersonInput.parse(profileInput(row));
        const { orgPersonId } = await createOrgPerson(tx, ctx, input);
        ids.set(row.id, orgPersonId);
        if (row.personId === null) continue;
        await linkPerson(tx, ctx, {
          orgPersonId,
          personId: ids.get(row.personId),
          sharedFields: SHARED_PROFILE_FIELDS.filter((field) =>
            row.sharedFields.includes(field),
          ),
        });
      }
    },
  },
  {
    name: 'sectionHistory',
    order: 70,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.sectionAssignment) {
        const { sectionAssignmentId } = await recordSectionHistory(tx, ctx, {
          orgPersonId: ids.get(row.orgPersonId),
          ensembleId: ids.get(row.ensembleId),
          sectionId: ids.get(row.sectionId),
          validDuring: row.validDuring,
        });
        ids.set(row.id, sectionAssignmentId);
      }
    },
  },
  {
    name: 'roles',
    order: 80,
    async run(tx, ctx, plan, ids) {
      // Oldest first: a closed range is a grant and then a revocation, before the next grant.
      const rows = [...plan.rows.roleAssignment].sort((a, b) =>
        Temporal.Instant.compare(a.validDuring.from, b.validDuring.from),
      );
      for (const row of rows) {
        const input = GrantRoleInput.parse({
          orgPersonId: ids.get(row.orgPersonId),
          role: row.role,
          ...(row.scopeGroupId === null
            ? {}
            : { scopeGroupId: ids.get(row.scopeGroupId) }),
          ...(row.productionId === null
            ? {}
            : { productionId: ids.get(row.productionId) }),
          at: row.validDuring.from.toString(),
        });
        const { roleAssignmentId } = await grantRole(tx, ctx, input);
        if (roleAssignmentId === null) {
          throw new Error('a role grant wrote nothing');
        }
        ids.set(row.id, roleAssignmentId);
        const { to } = row.validDuring;
        if (to !== null) {
          await revokeRole(tx, ctx, { roleAssignmentId, at: to.toString() });
        }
      }
    },
  },
  {
    name: 'access',
    order: 90,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.policyBinding) {
        const input = SetPolicyBindingInput.parse({
          policy: row.policy,
          audience: row.audience,
        });
        await setPolicyBinding(tx, ctx, input);
        const [written] = await tx
          .select({ id: schema.policyBinding.id })
          .from(schema.policyBinding)
          .where(
            and(
              eq(schema.policyBinding.orgId, ids.get(plan.orgId)),
              eq(schema.policyBinding.policy, input.policy),
            ),
          );
        if (!written) throw new Error('a seeded policy binding is missing');
        ids.set(row.id, written.id);
      }
    },
  },
  {
    name: 'schedule',
    order: 100,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.production) {
        // Past ones are created `confirmed`; the `transitions` step moves them on.
        const over = row.state === 'completed' || row.state === 'cancelled';
        const input = CreateProductionInput.parse({
          ensembleId: ids.get(row.ensembleId),
          seasonId: ids.get(row.seasonId),
          name: row.name,
          state: over ? 'confirmed' : row.state,
          ...present({ invitationModeOverride: row.invitationModeOverride }),
        });
        ids.set(row.id, (await createProduction(tx, ctx, input)).productionId);
      }
      for (const row of plan.rows.event) {
        const input = CreateEventInput.parse({
          ...present({
            title: row.title,
            location: row.location,
            public: row.public,
            weightOverride: row.weightOverride,
            invitationModeOverride: row.invitationModeOverride,
          }),
          productionId:
            row.productionId === null ? null : ids.get(row.productionId),
          eventTypeId: ids.get(row.eventTypeId),
          status: 'scheduled',
          timing: {
            allDay: false,
            startsAt: row.startsAt.toString(),
            endsAt: row.endsAt.toString(),
            timeZone: row.timeZone,
            callAt: row.callAt?.toString() ?? null,
          },
        });
        ids.set(row.id, (await createEvent(tx, ctx, input)).eventId);
      }
    },
  },
  {
    name: 'cancellations',
    order: 130,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.event) {
        if (row.status === 'scheduled') continue;
        await setEventStatus(tx, ctx, {
          eventId: ids.get(row.id),
          status: row.status as EventStatus,
        });
      }
    },
  },
  {
    name: 'transitions',
    order: 170,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.production) {
        const state = row.state as ProductionState;
        if (state !== 'completed' && state !== 'cancelled') continue;
        const events = plan.rows.event
          .filter((e) => e.productionId === row.id)
          .sort((a, b) => Temporal.Instant.compare(a.startsAt, b.startsAt));
        const instant =
          state === 'completed' ? events.at(-1)?.endsAt : row.cancelledAt;
        await transitionProduction(tx, deriveContext(ctx, instant ?? ctx.now), {
          productionId: ids.get(row.id),
          to: state,
        });
      }
    },
  },
  {
    // Run before synthetic go-live so even a live fixture has an evaluation outbox.
    name: 'evaluationMail',
    order: 185,
    async run(tx, ctx, plan, ids) {
      const orgId = ids.get(plan.orgId);
      const [allowed] = plan.rows.mailAllowlistEntry;
      const [capture] = plan.rows.capturedMail;
      if (!allowed || !capture?.originId)
        throw new Error('Missing synthetic evaluation mail');
      const { entry } = await addMailAllowlistEntry(
        tx,
        ctx,
        AddMailAllowlistEntryInput.parse({ address: evaluationMail.allowed }),
      );
      ids.set(allowed.id, entry.id);
      // Stand-in for the future report schedule. Each seeded tenant gets a distinct origin.
      const originId = uuidv7(ctx.clock);
      ids.set(capture.originId, originId);
      const mailer = createOrgMailer({
        provider: {
          kind: 'recording',
          send: () =>
            Promise.reject(new Error('Synthetic mail must be captured')),
        },
        logger: createLogger({
          clock: ctx.clock,
          policy: redactionPolicy([]),
          level: 'warn',
        }),
      });
      const { capturedMailId } = await mailer.send(
        tx,
        {
          orgId,
          origin: 'report',
          originId,
          idempotencyKey: null,
          replay: null,
        },
        {
          origin: { kind: 'org', orgId },
          stream: 'transactional',
          from: { address: evaluationMail.from },
          to: [{ address: evaluationMail.recipient }],
          subject: evaluationMail.subject,
          text: evaluationMail.text,
        },
      );
      if (!capturedMailId) throw new Error('Missing synthetic capture');
      ids.set(capture.id, capturedMailId);
      for (const { id, name, kind, subject, body } of plan.rows
        .messageTemplate) {
        const { templateId } = await createMessageTemplate(
          tx,
          ctx,
          CreateMessageTemplateInput.parse({ name, kind, subject, body }),
        );
        ids.set(id, templateId);
      }
    },
  },
  {
    name: 'goLive',
    order: 190,
    async run(tx, ctx, plan) {
      if (plan.status !== 'live') return;
      // A synthetic live org is not a real go-live, so it passes no gates (#58).
      for (const { slug } of plan.rows.org) {
        await goLive(tx, ctx, { confirmSlug: slug }, { gates: [] });
      }
    },
  },
];
