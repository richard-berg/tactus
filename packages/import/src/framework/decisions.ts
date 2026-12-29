import { MappingReviewItem } from '@tactus/commands';
import type { schema } from '@tactus/db';
import { ImportJson } from '@tactus/domain';
import { canonicalJson, fingerprint } from './canonical.ts';
import { ImportError } from './import-error.ts';
import type {
  DecideOptions,
  MapStage,
  ReviewKind,
  StageInput,
} from './stage.ts';

export type StoredDecision = Pick<
  typeof schema.importDecision.$inferSelect,
  'kind' | 'subjectKey' | 'fingerprint' | 'value'
>;

export interface DecisionCollector {
  forStage(stage: Pick<MapStage, 'kinds'>): StageInput['decide'];
  savedDecision: NonNullable<StageInput['savedDecision']>;
  wouldReopen: NonNullable<StageInput['wouldReopen']>;
  items(): MappingReviewItem[];
}

type DecisionMatch<V> = { matched: true; value: V } | { matched: false };

function invalid(): never {
  throw new ImportError('unexpected_response');
}

function decisionKey(kind: string, subjectKey: string): string {
  return canonicalJson([kind, subjectKey]);
}

function requiresReview<P, V>(
  kind: ReviewKind<P, V>,
  decision: StoredDecision | undefined,
) {
  return (
    decision !== undefined && kind.reopenOnChange?.(decision.value) === true
  );
}

export function matchDecision<P, V>(
  kind: ReviewKind<P, V>,
  currentFingerprint: string,
  stored: StoredDecision | undefined,
): DecisionMatch<V> {
  if (
    kind.readOnly ||
    stored === undefined ||
    stored.kind !== kind.kind ||
    stored.fingerprint !== currentFingerprint
  ) {
    return { matched: false };
  }

  try {
    const parsed = kind.value.safeParse(stored.value);

    if (!parsed.success || !ImportJson.safeParse(parsed.data).success) {
      return { matched: false };
    }

    return { matched: true, value: parsed.data };
  } catch {
    // A previous schema's value can also fail a refinement or transform.
    return { matched: false };
  }
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareItems(
  left: MappingReviewItem,
  right: MappingReviewItem,
): number {
  return (
    compareText(left.kind, right.kind) ||
    compareText(left.sortKey, right.sortKey) ||
    compareText(left.subjectKey, right.subjectKey)
  );
}

export function createDecisionCollector(
  decisions: readonly StoredDecision[],
): DecisionCollector {
  const stored = new Map<string, StoredDecision>();
  const seen = new Set<string>();
  const items: MappingReviewItem[] = [];

  for (const decision of decisions) {
    const key = decisionKey(decision.kind, decision.subjectKey);

    if (stored.has(key)) invalid();

    stored.set(key, decision);
  }

  return {
    wouldReopen(kind, key) {
      return (
        stored.size > 0 &&
        requiresReview(kind, stored.get(decisionKey(kind.kind, key)))
      );
    },
    savedDecision(kind, key, subject) {
      const decision = stored.get(decisionKey(kind.kind, key));
      if (decision === undefined) return undefined;
      const match = matchDecision(kind, fingerprint(subject), decision);
      return match.matched ? match.value : undefined;
    },

    forStage(stage) {
      const registered = new Map<string, ReviewKind<unknown, unknown>>();

      for (const kind of stage.kinds) {
        if (registered.has(kind.kind)) invalid();
        registered.set(kind.kind, kind);
      }

      return function decide<P, V>(
        kind: ReviewKind<P, V>,
        opts: DecideOptions<P, V>,
      ): V {
        try {
          const registration = registered.get(kind.kind);

          if (
            registration === undefined ||
            registration.proposal !== kind.proposal ||
            registration.value !== kind.value
          ) {
            invalid();
          }

          if (
            typeof opts.subjectKey !== 'string' ||
            typeof opts.sortKey !== 'string' ||
            typeof opts.blocking !== 'boolean' ||
            opts.subjectKey.includes('\0') ||
            opts.sortKey.includes('\0')
          ) {
            invalid();
          }

          const key = decisionKey(kind.kind, opts.subjectKey);

          if (seen.has(key)) invalid();

          const currentFingerprint = fingerprint(opts.subject);
          const proposal = kind.proposal.safeParse(opts.proposal);
          const fallback = kind.value.safeParse(opts.defaultValue);

          if (!proposal.success || !fallback.success) invalid();

          const previous = stored.get(key);
          const match = matchDecision(
            kind,
            currentFingerprint,
            opts.reopen ? undefined : previous,
          );
          const blocking =
            opts.blocking ||
            opts.reopen === true ||
            (!match.matched && requiresReview(kind, previous));

          const item = MappingReviewItem.safeParse({
            kind: kind.kind,
            subjectKey: opts.subjectKey,
            fingerprint: currentFingerprint,
            blocking,
            status: match.matched
              ? 'decided'
              : blocking
                ? 'pending'
                : 'defaulted',
            proposal: proposal.data,
            defaultValue: fallback.data,
            sortKey: opts.sortKey,
          });

          if (!item.success) invalid();

          seen.add(key);
          items.push(item.data);

          return match.matched ? match.value : fallback.data;
        } catch {
          throw new ImportError('unexpected_response');
        }
      };
    },

    items() {
      return [...items].sort(compareItems);
    },
  };
}

/** Hash review content and saved values independently of database row order. */
export function reviewRevision(
  items: readonly MappingReviewItem[],
  decisions: readonly StoredDecision[],
): string {
  return fingerprint([
    items.map((item) => fingerprint(item)).sort(),
    decisions.map((decision) => fingerprint(decision)).sort(),
  ]);
}
