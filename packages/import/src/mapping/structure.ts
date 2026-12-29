import type { InstantRange } from '@tactus/db';
import {
  ChoirGeniusRecords,
  EnsembleName,
  HexColor,
  MondayConfig,
  SectionAbbreviation,
  SectionName,
  type ExternalKey,
  type MondayRosterItem,
} from '@tactus/domain';
import { z } from 'zod';
import {
  canonicalJson,
  defineStage,
  type PlannedWrite,
  type StageInput,
} from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';
import { catalogKey, fact } from './facts.ts';
import { required, type MappedPerson, type PeopleResult } from './people.ts';
import type { MappedSeason, SeasonCalendar } from './seasons.ts';

const ensembleName = z.strictObject({ name: EnsembleName });
const ensembleReview = {
  kind: 'structure.ensemble',
  proposal: ensembleName,
  value: ensembleName,
};
const section = z.strictObject({
  action: z.literal('section'),
  parent: SectionName.optional(),
  name: SectionName,
  abbreviation: SectionAbbreviation,
  color: HexColor,
});
const voicePart = {
  kind: 'structure.voice_part',
  proposal: z.strictObject({
    label: z.string(),
    color: HexColor.nullable(),
    conflictingEdit: section.optional(),
    conflictingParent: SectionName.optional(),
    conflictingParts: z.array(z.string()).optional(),
  }),
  value: z.discriminatedUnion('action', [
    section,
    z.strictObject({ action: z.literal('none') }),
  ]),
};
const disagreement = {
  kind: 'structure.section_disagreement',
  proposal: z.strictObject({
    displayName: z.string(),
    monday: z.string(),
    choirgenius: z.string(),
    season: z.string(),
  }),
  value: z.enum(['monday', 'choirgenius']),
};

const parents = ['Soprano', 'Alto', 'Tenor', 'Bass'];
const palette = [
  '#b03a5b',
  '#8e5bb5',
  '#2f7ea8',
  '#3d8b5f',
  '#b35d18',
  '#6d659f',
  '#287375',
  '#876334',
];
function parentColor(parent: string, index: number) {
  const canonical = parents.indexOf(parent);
  return required(palette[canonical >= 0 ? canonical : index % palette.length]);
}

function parseLabel(label: string, color: string | null) {
  const match =
    /^(s(?:oprano)?|a(?:lto)?|t(?:enor)?|b(?:ass)?)\s*([12])$/iu.exec(
      label.trim(),
    );
  if (!match) return { action: 'none' } as const;
  const initial = required(match[1]?.[0]).toUpperCase();
  const parent = required(parents.find((name) => name.startsWith(initial)));
  const number = required(match[2]);
  return {
    action: 'section',
    parent,
    name: parent + ' ' + number,
    abbreviation: initial + number,
    color: color ?? parentColor(parent, 0),
  } as const;
}

interface Voice {
  key: ExternalKey;
  label: string;
  fromMonday: boolean;
  color: string | null;
  sourceOrder: number;
  startsOn: string;
  position: number;
}

/** Prefer the latest approved season's display order, then older and CG-only labels.
 * Some catalog labels have no members, and some rows lack a catalog entry. */
async function voices(
  input: StageInput,
  { boards, auditions, people, calendar }: PeopleResult,
) {
  const entries = new Map<string, Voice>();
  const monday = input.sources.find((s) => s.connector === 'monday');
  const cg = input.sources.find((s) => s.connector === 'choirgenius');
  let position = 0;
  function add(
    sourceId: string,
    type: string,
    id: string,
    raw?: string | null,
    startsOn = '',
  ) {
    const key = catalogKey(sourceId, type, id);
    const name = identityKey(key);
    const previous = entries.get(name);
    if (previous && previous.startsOn >= startsOn) return;
    entries.set(name, {
      key,
      label: id,
      fromMonday: type === 'monday.voice_part',
      color: HexColor.safeParse(raw).data ?? null,
      sourceOrder: previous?.sourceOrder ?? entries.size,
      startsOn,
      position: position++,
    });
  }
  if (monday) {
    const title = (
      MondayConfig.parse(monday.config).columns.voicePart ?? 'Voice Part'
    )
      .trim()
      .toLowerCase();
    for (const board of [...boards.toReversed(), ...auditions]) {
      const startsOn = calendar.boardSeasons.get(board.boardId)?.startsOn;
      const column = board.statusColumns.findLast(
        (c) => c.title.trim().toLowerCase() === title,
      );
      const labels =
        column?.labels.toSorted(
          (a, b) =>
            (a.position ?? Infinity) - (b.position ?? Infinity) ||
            a.index - b.index,
        ) ?? [];
      for (const { label, color } of labels)
        add(monday.id, 'monday.voice_part', label, color, startsOn);
    }
    for (const person of people) {
      for (const { voicePart: voice } of [
        ...person.roster,
        ...person.auditions,
      ]) {
        if (voice) add(monday.id, 'monday.voice_part', voice.label);
      }
    }
  }
  if (cg) {
    for await (const voice of input.snapshot.read(
      cg.id,
      ChoirGeniusRecords,
      'choirgenius.voice_part',
    )) {
      add(cg.id, 'cg.voice_part', voice.name);
    }
    for (const { accounts } of people) {
      for (const account of accounts) {
        if (account.voicePart) add(cg.id, 'cg.voice_part', account.voicePart);
      }
    }
  }
  return [...entries.values()].sort(
    (a, b) => b.startsOn.localeCompare(a.startsOn) || a.position - b.position,
  );
}

function rosterParts<T>(rows: MondayRosterItem[], sections: Map<string, T>) {
  const parts = new Map<string, T>();
  for (const { voicePart } of rows) {
    if (!voicePart) continue;
    const section = sections.get(voicePart.label);
    if (section !== undefined) parts.set(voicePart.label, section);
  }
  return parts;
}

/** A reviewed merge cannot put a person in two sections for one season.
 * Only include directory labels in the review, never individual records. */
function incompatibleParts(people: MappedPerson[], names: Map<string, string>) {
  const conflicts = new Map<string, Set<string>>();
  for (const { bySeason } of people) {
    for (const rows of bySeason.values()) {
      if (rows.length < 2) continue;
      const parts = rosterParts(rows, names);
      if (new Set(parts.values()).size < 2) continue;
      for (const [label, name] of parts) {
        const others = conflicts.get(label) ?? new Set<string>();
        for (const [other, otherName] of parts) {
          if (otherName !== name) others.add(other);
        }
        conflicts.set(label, others);
      }
    }
  }
  return conflicts;
}

async function mapSections(
  input: StageInput,
  data: PeopleResult,
  ensembleId: ExternalKey,
  writes: PlannedWrite[],
) {
  const roots = new Map<string, ExternalKey>();
  const leaves = new Map<string, Voice[]>();
  const monday = new Map<string, ExternalKey>();
  const choirgenius = new Map<string, ExternalKey>();
  // Preserve board order and source keys, but let an edit on *any* alias
  // determine the shared leaf. Reopen incompatible explicit choices together.
  const choices = new Map<
    string,
    { value: z.infer<typeof section>; edited: boolean }
  >();
  const conflicts = new Set<string>();
  const names = new Map<string, string>();
  const entries = (await voices(input, data)).map((voice) => {
    const { key, label, fromMonday, color } = voice;
    const subject = { label, color };
    const id = identityKey(key);
    const saved = input.savedDecision?.(voicePart, id, subject);
    const fallback = parseLabel(label, color);
    const value = saved ?? fallback;
    if (value.action === 'section') {
      const prior = choices.get(value.name);
      if (
        saved &&
        prior?.edited &&
        canonicalJson(prior.value) !== canonicalJson(value)
      )
        conflicts.add(value.name);
      if (saved || !prior)
        choices.set(value.name, { value, edited: saved !== undefined });
      if (fromMonday) names.set(label, value.name);
    }
    return { voice, id, subject, saved, fallback };
  });
  // Section names are unique across the whole ensemble, including roots.
  // Check the effective choices after edits on aliases have been resolved.
  const parentConflicts = new Map<string, string>();
  for (const {
    value: { name, parent },
  } of choices.values()) {
    if (parent && choices.has(parent)) {
      parentConflicts.set(name, parent);
      parentConflicts.set(parent, parent);
    }
  }
  const incompatible = incompatibleParts(data.people, names);
  for (const [
    index,
    { voice, id, subject, saved, fallback },
  ] of entries.entries()) {
    const { label } = subject;
    const others = voice.fromMonday ? incompatible.get(label) : undefined;
    const selected = saved ?? fallback;
    const conflictingParent =
      selected.action === 'section'
        ? parentConflicts.get(selected.name)
        : undefined;
    const reopen =
      others !== undefined ||
      conflictingParent !== undefined ||
      (selected.action === 'section' && conflicts.has(selected.name));
    const value = input.decide(voicePart, {
      subjectKey: id,
      subject,
      proposal: {
        ...subject,
        ...(reopen &&
          saved?.action === 'section' && { conflictingEdit: saved }),
        ...(others && { conflictingParts: [...others].sort() }),
        ...(conflictingParent && { conflictingParent }),
      },
      defaultValue: fallback,
      blocking: fallback.action === 'none',
      reopen,
      sortKey: String(index + 1).padStart(6, '0'),
    });
    if (reopen || value.action === 'none') continue;

    const parts = leaves.get(value.name) ?? [];
    parts.push(voice);
    leaves.set(value.name, parts);
  }
  let sortOrder = 0;
  for (const [name, parts] of leaves) {
    // Keep the original key for aliases like S1 and Soprano 1. Assignment
    // keys include it and must survive changes to the display order.
    parts.sort((a, b) => a.sourceOrder - b.sourceOrder);
    const key = required(parts[0]).key;
    const { abbreviation, color, parent } = required(choices.get(name)).value;
    let parentSectionId: ExternalKey | undefined;
    if (parent) {
      parentSectionId = roots.get(parent);
      if (!parentSectionId) {
        parentSectionId = {
          sourceId: ensembleId.sourceId,
          type: 'import.section_parent',
          id: parent,
        };
        const parentTint = parentColor(parent, roots.size);
        roots.set(parent, parentSectionId);
        writes.push({
          op: 'section.upsert',
          key: parentSectionId,
          input: { name: parent, color: parentTint, sortOrder: roots.size },
          refs: { ensembleId },
        });
      }
    }
    writes.push({
      op: 'section.upsert',
      key,
      aliases: parts.slice(1).map((part) => part.key),
      input: { name, abbreviation, color, sortOrder: ++sortOrder },
      refs: { ensembleId, ...(parentSectionId && { parentSectionId }) },
    });
    for (const { label, fromMonday } of parts) {
      const catalog = fromMonday ? monday : choirgenius;
      catalog.set(label, key);
    }
  }
  return { monday, choirgenius };
}

export interface StructureResult extends SeasonCalendar {
  ensemble: ExternalKey;
  sections: {
    monday: Map<string, ExternalKey>;
    choirgenius: Map<string, ExternalKey>;
  };
}

function mapAssignments(
  input: StageInput,
  person: MappedPerson,
  structure: StructureResult,
  writes: PlannedWrite[],
) {
  const { bySeason, accounts, cluster } = person;
  const account = accounts.find((account) => account.voicePart);
  const { sections, ensemble } = structure;
  const cg = account?.voicePart && sections.choirgenius.get(account.voicePart);
  function record(sectionId: ExternalKey, range: InstantRange) {
    writes.push(
      fact(
        cluster.primaryKey,
        { kind: 'section_assignment', sectionId, ensembleId: ensemble },
        range,
      ),
    );
  }
  if (!bySeason.size) {
    // Audition rows supply identity and possible voice labels, never membership.
    if (cg && !cluster.keys.some((k) => k.type === 'monday.item'))
      record(cg, { from: input.importedAt, to: null });
    return;
  }

  let previous: { key: ExternalKey; range: MappedSeason['range'] } | undefined;
  const latest = [...bySeason.keys()].at(-1);
  for (const [season, rows] of bySeason) {
    const parts = rosterParts(rows, sections.monday);
    // One resolved leaf may have several aliases. Contradictory choices
    // are pending and cannot produce a speculative overlapping history.
    if (new Set(parts.values()).size !== 1) continue;
    const [label, selected] = required([...parts].at(-1));
    let key = selected;
    if (season === latest && account?.voicePart && cg && key !== cg) {
      const subject = {
        monday: label,
        choirgenius: account.voicePart,
        season: season.name,
      };
      const answer = input.decide(disagreement, {
        subjectKey: identityKey(cluster.primaryKey),
        subject,
        proposal: { ...subject, displayName: cluster.displayName },
        defaultValue: 'monday',
        blocking: false,
        sortKey: cluster.clusterId,
      });
      if (answer === 'choirgenius') key = cg;
    }
    if (previous?.key === key && previous.range.to.equals(season.range.from)) {
      previous.range.to = season.range.to;
      continue;
    }
    if (previous) record(previous.key, previous.range);
    previous = { key, range: { ...season.range } };
  }
  if (previous) record(previous.key, previous.range);
}

export const structureStage = defineStage({
  name: 'structure',
  after: ['people'],
  kinds: [ensembleReview, voicePart, disagreement],
  async run(input) {
    const people = input.prior<PeopleResult>('people');
    const sourceId = required(input.sources[0]).id;
    const ensemble = { sourceId, type: 'import.ensemble', id: 'default' };
    const fallback = { name: input.org.name };
    const value = input.decide(ensembleReview, {
      subjectKey: identityKey(ensemble),
      subject: fallback,
      proposal: fallback,
      defaultValue: fallback,
      blocking: false,
      sortKey: 'default',
    });
    const writes: PlannedWrite[] = [
      {
        op: 'ensemble.upsert',
        key: ensemble,
        input: { ...value, isDefault: true },
      },
    ];
    for (const { key, name, startsOn, endsOn } of people.calendar.seasons) {
      writes.push({
        op: 'season.upsert',
        key,
        input: { name, startsOn, endsOn },
      });
    }
    const sections = await mapSections(input, people, ensemble, writes);
    const data: StructureResult = { ensemble, ...people.calendar, sections };
    for (const person of people.people)
      mapAssignments(input, person, data, writes);
    return { writes, data };
  },
});
