import type { Temporal } from '@tactus/clock';
import type {
  AbsenceRounding,
  AttendanceCategory,
  AudienceExpression,
  AudienceIssue,
  AudienceIssueCode,
  CustomFieldType,
  Operand,
  ProductionState,
  RosterCategory,
} from '@tactus/domain';
import { AppError } from '@tactus/observability';

export interface InstantRange {
  from: Temporal.Instant;
  to: Temporal.Instant | null;
}

export interface AudienceCatalog {
  orgId: string;
  timeZone: string;
  /** `org_settings.absence_rounding`, for `attendanceScore`. */
  absenceRounding: AbsenceRounding;
  defaultEnsembleId: string | null;
  ensembles: readonly { id: string }[];
  sections: readonly {
    id: string;
    ensembleId: string;
    parentId: string | null;
  }[];
  groups: readonly {
    id: string;
    kind: 'manual' | 'expression';
    expression: AudienceExpression | null;
  }[];
  positions: readonly { id: string }[];
  rosterStateDefs: readonly { id: string; category: RosterCategory }[];
  attendanceValueDefs: readonly { id: string; category: AttendanceCategory }[];
  customFields: readonly {
    id: string;
    entity: string;
    key: string;
    type: CustomFieldType;
    dataClass: 'directory' | 'personal' | 'sensitive';
    options: readonly { value: string; retired: boolean }[] | null;
    retired: boolean;
  }[];
  seasons: readonly {
    id: string;
    startsOn: Temporal.PlainDate;
    endsOn: Temporal.PlainDate;
  }[];
  productions: readonly {
    id: string;
    ensembleId: string;
    seasonId: string | null;
    state: ProductionState;
    span: InstantRange | null;
    anchor: {
      eventId: string;
      start: Temporal.Instant;
      end: Temporal.Instant;
    } | null;
  }[];
  events: readonly { id: string }[];
}

export interface AudienceContext {
  now: Temporal.Instant;
  catalog: AudienceCatalog;
  subject?: { productionId: string };
}

export type AudienceErrorCode =
  | AudienceIssueCode
  | 'groupCycle'
  | 'invalidTimeZone'
  | 'tenantMismatch'
  | 'operandNotSupported'
  /** A hand-built resolved tree that `resolveAudience()` can't produce. */
  | 'invalidTree';

export class AudienceError extends AppError<'Audience expression could not be resolved'> {
  readonly code: AudienceErrorCode;
  readonly path: AudienceIssue['path'];

  constructor(code: AudienceErrorCode, path: AudienceIssue['path'] = []) {
    super('Audience expression could not be resolved');
    this.code = code;
    this.path = path;
  }
}

export type EvaluationTime =
  { kind: 'instant'; at: Temporal.Instant } | { kind: 'atFact' };
export type ResolvedTime =
  EvaluationTime | { kind: 'range'; range: InstantRange | null };
type Leaf<K extends Operand['kind']> = Extract<Operand, { kind: K }>;
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type ResolvedExpr =
  | { kind: 'and' | 'or'; of: ResolvedExpr[] }
  | { kind: 'not'; of: ResolvedExpr }
  | ResolvedNode;

type ResolvedNode =
  | Leaf<'people'>
  | (Without<Leaf<'inSection' | 'holdsPosition' | 'hasRole'>, 'at'> & {
      at: ResolvedTime;
    })
  | { kind: 'inGroup'; group: string; at: ResolvedTime; manual: true }
  | { kind: 'inGroup'; group: string; at: ResolvedTime; expanded: ResolvedExpr }
  | (Omit<Leaf<'roster'>, 'at' | 'production'> & {
      at: ResolvedTime;
      production: string | null;
    })
  | (Without<Leaf<'rsvp' | 'notResponded'>, 'target'> & {
      target:
        | { event: string }
        | {
            production: string | null;
            match: 'all' | 'any';
            upcoming: boolean;
          };
      evalAt: EvaluationTime;
    })
  | (Leaf<'attended'> & { evalAt: EvaluationTime })
  | (Omit<Leaf<'attendanceScore'>, 'scope'> & {
      scope:
        InstantRange | null | { kind: 'production'; production: string | null };
      rounding: AbsenceRounding;
      evalAt: EvaluationTime;
    })
  | (Omit<Leaf<'auditionStage'>, 'season'> & { season?: string | null })
  | (Leaf<'customField'> & { key: string; type: CustomFieldType })
  | (Omit<Leaf<'performed'>, 'within' | 'where'> & {
      within: InstantRange | null;
      where?: ResolvedExpr;
      evalAt: EvaluationTime;
    });

export interface ResolvedAudience {
  version: 1;
  root: ResolvedExpr;
}
