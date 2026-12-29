import { seasonRange, ExternalKey } from '@tactus/domain';
import {
  renderChoirGeniusSchedule,
  type ReviewItem,
  type DecisionInput,
} from '@tactus/import/testing';
import { createRng, type SyntheticOrg } from '@tactus/synthetic';
import { z } from 'zod';
import { renderMonday } from './render.ts';

export function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Missing synthetic reference');
  return value;
}

// Recover the renderer's external keys by source order, never by the name
// matching rules under test. IDs in this index never enter the wire payloads.
export function sourcesWithKeys(org: SyntheticOrg) {
  const { rows } = org;
  const cg = renderChoirGeniusSchedule(org);
  const monday = renderMonday(org);
  const people = new Map<string, string>();
  const events = new Map(
    rows.event.map(({ id }, i) => [id, required(cg.events[i]).id]),
  );
  const cycles = new Map<string, string>();
  const auditions = new Map<string, string>();
  const accounts = new Set<string>();
  const contacts = new Set<string>();
  const variants = createRng(org.seed).fork('roundtrip.names');
  for (const [i, person] of rows.orgPerson
    .filter((p) => p.personId)
    .entries()) {
    people.set('cg.account/' + required(cg.accounts.rows[i]).uid, person.id);
    accounts.add(person.id);
    contacts.add(person.id);
  }
  for (const [i, season] of rows.season.entries()) {
    const board = required(monday.boards[i]);
    for (const [j, production] of rows.production
      .filter((p) => p.seasonId === season.id)
      .entries()) {
      cycles.set(production.id, board.id + '/cycle_' + String(j));
    }
    const { from } = seasonRange(season, org.shape.timeZone);
    const assignments = rows.sectionAssignment.filter(
      (a) =>
        a.ensembleId === rows.ensemble[0]?.id &&
        a.validDuring.from.equals(from),
    );
    for (const [j, assignment] of assignments.entries()) {
      const item = required(board.items[j]);
      const { orgPersonId } = assignment;
      people.set('monday.item/' + item.id, orgPersonId);
      if (j % 5 !== 4) contacts.add(orgPersonId);
      // Keep CG's display name (and therefore the grid) unchanged. A seeded
      // subset of the other spelling can only be joined by reviewing a name.
      if (!accounts.has(orgPersonId)) continue;
      const variant = variants.int(0, 5);
      if (variant === 0) item.name = item.name.replace(' ', ' Quinn ');
      if (variant === 1)
        item.name = item.name.replace(/[aeiou]/iu, '$&\u0301').normalize('NFC');
    }
  }
  const board = required(monday.boards.at(-1));
  for (const [i, audition] of rows.audition.entries()) {
    const item = required(board.items[i]);
    people.set('monday.item/' + item.id, audition.orgPersonId);
    contacts.add(audition.orgPersonId);
    auditions.set(audition.id, item.id);
  }
  return { cg, monday, people, events, cycles, auditions, accounts, contacts };
}

export function renderSources(org: SyntheticOrg) {
  const { cg, monday } = sourcesWithKeys(org);
  return { cg, monday };
}

export function groundTruthDecisions(
  org: SyntheticOrg,
  items: ReviewItem[],
): DecisionInput[] {
  const { people } = sourcesWithKeys(org);
  return items
    .filter((i) => i.status === 'pending')
    .map(({ id, kind, subjectKey, defaultValue }) => {
      if (kind === 'identity.link') {
        const pair = subjectKey
          .split('|')
          .map((key) => required(people.get(key.slice(key.indexOf('/') + 1))));
        if (pair.length !== 2)
          throw new Error('Invalid synthetic identity pair');
        return {
          reviewItemId: id,
          value: pair[0] === pair[1] ? 'same' : 'different',
        };
      }
      if (kind === 'identity.partition') {
        const keys = required(
          z.array(z.array(ExternalKey)).safeParse(defaultValue).data,
        ).flat();
        const groups = Map.groupBy(keys, (k) =>
          required(people.get(k.type + '/' + k.id)),
        );
        return { reviewItemId: id, value: [...groups.values()] };
      }
      throw new Error('Unexpected blocking review kind');
    });
}
