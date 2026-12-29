import type { ConnectorKind } from '@tactus/domain';
import { z } from 'zod';
import {
  defineStage,
  ImportError,
  type ImportSourceRow,
  type MapStage,
  type StageInput,
} from '../framework/index.ts';
import { identityKey, kinds, PersonCandidate } from './model.ts';
import { resolvePeople } from './match.ts';

export {
  identityKey,
  normalizeEmail,
  normalizeName,
  PersonCandidate,
  type IdentityCluster,
  type IdentityResult,
} from './model.ts';
export { matchPeople, type IdentityDecisions } from './match.ts';

export interface CandidateProvider {
  recordKind: string;
  sourceKind: ConnectorKind;
  toCandidate(record: unknown, source: ImportSourceRow): PersonCandidate | null;
}

export function defineCandidateProvider<K extends string>(
  provider: CandidateProvider & { recordKind: K },
): CandidateProvider & { recordKind: K } {
  return provider;
}

/** A provider factory can index related snapshot records once per mapping pass. */
export function identityStage(
  registration:
    CandidateProvider[] | ((input: StageInput) => Promise<CandidateProvider[]>),
): MapStage {
  return defineStage({
    name: 'identity',
    after: [],
    kinds,
    async run(input) {
      const providers =
        typeof registration === 'function'
          ? await registration(input)
          : registration;
      const candidates: PersonCandidate[] = [];
      const existing = new Map<string, string>();
      const aliases = new Set<string>();
      for (const source of input.sources) {
        for (const provider of providers) {
          if (source.connector !== provider.sourceKind) continue;
          const kind = provider.recordKind;
          for await (const record of input.snapshot.read(
            source.id,
            { [kind]: z.unknown() },
            kind,
          )) {
            const value = provider.toCandidate(record, source);
            if (value === null) continue;
            const parsed = PersonCandidate.safeParse(value);
            if (!parsed.success || parsed.data.key.sourceId !== source.id) {
              throw new ImportError('unexpected_response');
            }
            const candidate = parsed.data;
            const ref = input.refs.get(candidate.key);
            if (ref !== undefined) {
              if (ref.entityType !== 'org_person')
                throw new ImportError('commit_conflict');
              // Replay the preview's identity graph. Newly bound aliases
              // still participate in the commit command's conflict checks.
              if (!ref.createdInThisRun) {
                const key = identityKey(candidate.key);
                existing.set(key, ref.entityId);
                if (ref.createdAsAlias) aliases.add(key);
              }
            }
            candidates.push(candidate);
          }
        }
      }
      return {
        writes: [],
        data: resolvePeople(candidates, existing, input, aliases),
      };
    },
  });
}
