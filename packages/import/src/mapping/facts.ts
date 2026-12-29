import type { InstantRange } from '@tactus/db';
import type { ExternalKey } from '@tactus/domain';
import { fingerprint, type PlannedWrite } from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';

type Target =
  | {
      kind: 'section_assignment';
      sectionId: ExternalKey;
      ensembleId: ExternalKey;
    }
  | { kind: 'position_holder'; positionId: ExternalKey }
  | { kind: 'group_membership'; groupId: ExternalKey };

export function fact(
  person: ExternalKey,
  target: Target,
  { from, to }: InstantRange,
): PlannedWrite {
  const key =
    target.kind === 'section_assignment'
      ? target.sectionId
      : target.kind === 'position_holder'
        ? target.positionId
        : target.groupId;
  const { kind, ...refs } = target;
  // identityKey escapes each component, including slashes in imported names.
  const id = [
    kind,
    identityKey(person),
    identityKey(key),
    from.toString(),
  ].join('/');
  return {
    op: kind + '.record',
    key: {
      sourceId: key.sourceId,
      type: 'import.fact',
      id: id.length > 512 ? fingerprint(id) : id,
    },
    input: {
      validDuring: { from: from.toString(), to: to?.toString() ?? null },
    },
    refs: { orgPersonId: person, ...refs },
  };
}
