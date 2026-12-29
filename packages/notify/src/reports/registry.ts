import type { Temporal, TimeContext } from '@tactus/clock';
import type { Actor, DbExecutor, schema } from '@tactus/db';
import type { Capability, Urgency } from '@tactus/domain';
import { AppError } from '@tactus/observability';
import { z } from 'zod';
import type { PlannedEmail } from '../notifications/plan.ts';
import {
  defineCatalog,
  type MergeFieldCatalog,
} from '../templates/catalogs/index.ts';
import {
  compileSystemTemplate,
  type CompiledTemplate,
  type SystemTemplateSource,
} from '../templates/engine.ts';

export interface PlanContext extends TimeContext {
  orgId: string;
  requestId: string;
  actor: Actor;
}
export type ReportScheduleRow = typeof schema.reportSchedule.$inferSelect;
export type ReportSubject = PlannedEmail['subjectRef'];
export interface ReportPermissions {
  can(
    capability: Capability,
    target?:
      | { kind: 'org' }
      | { kind: 'event'; eventId: string }
      | { kind: 'production'; productionId: string }
      | { kind: 'person'; orgPersonId: string },
  ): Promise<boolean>;
}
export type ReportPermissionLookup = (
  tx: DbExecutor,
  input: { orgId: string; orgPersonId: string; at: Temporal.Instant },
) => Promise<ReportPermissions | null>;

export interface ReportKind<P> {
  kind: string;
  parameters: z.ZodType<P>;
  /** Tenant references to verify on creation and every replacement of a schedule. */
  parameterReferences?(params: P): {
    ensembleId?: string | null;
    eventTypeIds?: readonly string[] | null;
  };
  urgency: Urgency;
  catalog: MergeFieldCatalog;
  template: SystemTemplateSource;
  canView(
    permissions: ReportPermissions,
    subject: ReportSubject,
    params: P,
  ): Promise<boolean>;
  plan(
    ctx: PlanContext & { locale: string; appUrl: string },
    tx: DbExecutor,
    params: P,
    firesAt: Temporal.Instant,
  ): Promise<
    | { send: false }
    | {
        send: true;
        data: unknown;
        inbox: PlannedEmail['inbox'];
        subjectRef: ReportSubject;
      }
  >;
}

export const ReportKindName = z
  .string()
  .max(200)
  .regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);

interface Registered extends ReportKind<unknown> {
  compiled: CompiledTemplate;
  parametersSchema: Record<string, unknown>;
}

export interface ReportKindRegistry {
  get(kind: string): Registered | undefined;
  kinds(): string[];
  permissions: ReportPermissionLookup;
}

// The composition root supplies the canonical app permission checker. Without it
// no candidate has verifiable access, including in read-only replays.
export function createReportKindRegistry(
  kinds: readonly ReportKind<unknown>[],
  permissions: ReportPermissionLookup = () => Promise.resolve(null),
): ReportKindRegistry {
  const entries = new Map<string, Registered>();
  for (const item of kinds) {
    const { kind, catalog, parameters } = item;
    const parametersSchema = z.toJSONSchema(parameters, { io: 'input' });
    if (
      entries.has(kind) ||
      !ReportKindName.safeParse(kind).success ||
      parametersSchema.type !== 'object' ||
      parametersSchema.additionalProperties !== false
    )
      throw new AppError('Invalid report registration');
    const checked = defineCatalog(
      catalog.kind,
      catalog.version,
      catalog.fields,
    );
    const compiled = compileSystemTemplate(item.template, checked);
    entries.set(kind, Object.freeze({ ...item, compiled, parametersSchema }));
  }
  return {
    get: (kind) => entries.get(kind),
    kinds: () => [...entries.keys()].sort(),
    permissions,
  };
}
