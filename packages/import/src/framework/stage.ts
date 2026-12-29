import type { Clock, Temporal } from '@tactus/clock';
import type {
  CommandContext,
  EntityWriter,
  PlannedWrite,
  runCommand,
} from '@tactus/commands';
import type { schema } from '@tactus/db';
import type {
  ExternalKey,
  ImportClusterPreview,
  ImportRunCounts,
  ProfilePreset,
} from '@tactus/domain';
import type { ObjectStore } from '@tactus/object-store';
import type { z } from 'zod';
import type { LeaveValue } from '../leave-value.ts';
import type { SnapshotReader } from './snapshot.ts';

export type { EntityWriter, PlannedWrite } from '@tactus/commands';

export type ImportSourceRow = Readonly<
  Pick<
    typeof schema.importSource.$inferSelect,
    'orgId' | 'id' | 'profileId' | 'connector' | 'label' | 'config'
  >
>;

export interface ExternalRefTarget {
  readonly entityType: string;
  readonly entityId: string;
  /** A batch in the run being mapped created this binding. */
  readonly createdInThisRun?: boolean;
  /** The binding was an alias of another key when first committed. */
  readonly createdAsAlias?: boolean;
  /** This was the last committed primary key of the retained person. */
  readonly personPrimary?: boolean;
  /** A bound event may have been cancelled since the schedule batch committed. */
  readonly eventCancelled?: true;
}

export interface ExternalRefLookup {
  get(key: ExternalKey): ExternalRefTarget | undefined;
}

export interface ReviewKind<P, V> {
  kind: string;
  proposal: z.ZodType<P>;
  value: z.ZodType<V>;
  /** Informational only. Its default is visible but accepts no decision. */
  readOnly?: boolean;
  /** Tenant references carried inside a valid answer, resolved before accepting an HTTP batch. */
  sourceIds?(value: V): readonly string[];
  /** Restrict submissions to the choices available on this review item. */
  valueFor?: (defaultValue: unknown, proposal: unknown) => z.ZodType<V>;
  /** A stale choice with identity consequences needs explicit review. */
  reopenOnChange?(value: unknown): boolean;
  /** Validate all effective values for this kind together, including defaults. */
  valueSet?: z.ZodType<V[]>;
}

export interface DecideOptions<P, V> {
  subjectKey: string;
  subject: unknown;
  proposal: P;
  defaultValue: V;
  blocking: boolean;
  /** A previously valid answer conflicts with another item in this preview.
   * Require a fresh answer or reset, keeping the same subject fingerprint. */
  reopen?: boolean;
  sortKey: string;
}

export interface StageInput {
  orgId: string;
  org: Readonly<{ name: string; timeZone: string }>;
  readonly leaveValue?: LeaveValue;
  /** Frozen across preview, decision changes and every commit retry. */
  importedAt: Temporal.Instant;
  preset: ProfilePreset;
  sources: readonly ImportSourceRow[];
  snapshot: SnapshotReader;

  decide<P, V>(kind: ReviewKind<P, V>, opts: DecideOptions<P, V>): V;

  /** Check a saved constraint before proposing new automatic matches. */
  savedDecision?<P, V>(
    kind: ReviewKind<P, V>,
    subjectKey: string,
    subject: unknown,
  ): V | undefined;

  /** Would discarding this answer require review, even if its facts changed?
   * This check never returns a stale answer. */
  wouldReopen?<P, V>(kind: ReviewKind<P, V>, subjectKey: string): boolean;

  prior<T>(stage: string, schema?: z.ZodType<T>): T;

  refs: ExternalRefLookup;
}

export interface StageResult {
  writes: PlannedWrite[];
  reviewClusters?: readonly ImportClusterPreview[];
  data?: unknown;
  dropped?: ImportRunCounts['dropped'];
}

export interface MapStage {
  name: string;
  after: readonly string[];
  kinds: readonly ReviewKind<unknown, unknown>[];
  run(input: StageInput): Promise<StageResult>;
}

export interface StagedWrite extends PlannedWrite {
  stage: string;
}

export interface MappingResult {
  readonly orgId: string;
  readonly runId: string;
  readonly writes: readonly StagedWrite[];
  readonly counts: ImportRunCounts;
  readonly reviewRevision: string;
}

export interface ImportDeps {
  signal?: AbortSignal;
  pool: Parameters<typeof runCommand>[0];
  clock: Clock;
  timeTravel: CommandContext['timeTravel'];
}

export interface MappingDeps extends ImportDeps {
  store: ObjectStore;
}

export type CommitDeps = ImportDeps;

export interface MappingArgs {
  orgId: string;
  runId: string;
  mappingId?: string;
  requestId?: string;
  purpose?: 'job.import.map' | 'job.import.commit';
  stages: readonly MapStage[];
  /** Registered operation to entity table, without executable writers. */
  entityTypes?: ReadonlyMap<string, string>;
}

export interface CommitPlanArgs {
  orgId: string;
  runId: string;
  requestId: string;
  stages: readonly MapStage[];
  writers: readonly EntityWriter<unknown>[];
  plan: MappingResult;
  batchSize?: number;
}
