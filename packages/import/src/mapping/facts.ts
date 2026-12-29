import type { InstantRange } from '@tactus/db';
import { ExternalKey } from '@tactus/domain';
import { fingerprint, type PlannedWrite } from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';

/** Some source catalogs identify entries by unbounded text. Keep ordinary
 * keys readable and reserve a separate type for digests, so even a literal
 * digest-shaped label cannot collide with a shortened key. */
export function catalogKey(
  sourceId: string,
  type: string,
  label: string,
): ExternalKey {
  const key = { sourceId, type, id: label };
  if (
    ExternalKey.shape.id.safeParse(label).success &&
    identityKey(key).length <= 2048
  )
    return key;
  return { sourceId, type: type + '.digest', id: fingerprint(label) };
}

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
