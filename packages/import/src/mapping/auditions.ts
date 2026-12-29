import { Temporal } from '@tactus/clock';
import {
  AuditionStageName,
  type AuditionCategory,
  type ExternalKey,
  type MondayAuditionItem,
} from '@tactus/domain';
import type { z } from 'zod';
import {
  defineStage,
  type PlannedWrite,
  type StageInput,
} from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';
import { applicantProfileInput, auditionInput } from './audition-inputs.ts';
import {
  auditionReviews,
  customFields,
  groupSeason,
  resultLabel,
} from './audition-reviews.ts';
import { catalogKey } from './facts.ts';
import {
  auditionContactDate,
  required,
  type MappedPerson,
  type PeopleResult,
} from './people.ts';
import type { StructureResult } from './structure.ts';

type GroupChoice = z.infer<typeof groupSeason.value>;
type Fields = z.infer<typeof customFields.value>;
const defaults = {
  website: { action: 'field', label: 'Website' },
  heard_about: { action: 'field', label: 'How they heard about us' },
} as const satisfies Fields;

/** Validate saved choices against the reviewed calendar, including renamed
 * seasons. Never silently merge two items for one person in one season. */
function mapGroups(
  input: StageInput,
  sourceId: string,
  people: MappedPerson[],
  { seasons, auditionSeasons }: StructureResult,
) {
  const byName = new Map(seasons.map((s) => [s.name, s.key]));
  const titles = new Set(
    people.flatMap((p) => p.auditions.map((r) => r.groupTitle)),
  );
  const choices = new Map(
    [...titles].map((title) => {
      const key = catalogKey(sourceId, 'monday.audition_group', title);
      const id = identityKey(key);
      const season = auditionSeasons.get(title);
      const fallback: GroupChoice = season
        ? { seasonName: season.name }
        : { action: 'skip' };
      const selected =
        input.savedDecision?.(groupSeason, id, title) ?? fallback;
      return [title, { key, id, selected, fallback }];
    }),
  );
  const duplicates = new Set<string>();
  for (const { auditions } of people) {
    const seen = new Map<string, string>();
    for (const { groupTitle } of auditions) {
      const { selected } = required(choices.get(groupTitle));
      if (!('seasonName' in selected)) continue;
      const prior = seen.get(selected.seasonName);
      if (prior !== undefined) {
        duplicates.add(prior);
        duplicates.add(groupTitle);
      }
      seen.set(selected.seasonName, groupTitle);
    }
  }
  const groups = new Map<string, ExternalKey>();
  const seasonNames = [...byName.keys()];
  for (const [groupTitle, { key, id, selected, fallback }] of choices) {
    const conflict =
      'seasonName' in selected &&
      (duplicates.has(groupTitle) || !byName.has(selected.seasonName));
    const value = input.decide(groupSeason, {
      subjectKey: id,
      subject: groupTitle,
      proposal: {
        groupTitle,
        seasonNames,
        ...(conflict && { conflictingSeason: selected.seasonName }),
      },
      defaultValue: fallback,
      blocking: 'action' in fallback,
      reopen: conflict,
      sortKey: key.id,
    });
    if (!conflict && 'seasonName' in value)
      groups.set(groupTitle, required(byName.get(value.seasonName)));
  }
  return groups;
}

const known = new Map<string, AuditionCategory>([
  ['Accepted', 'accepted'],
  ['Waitlist', 'waitlisted'],
  ['Rejected', 'declined'],
  ['Cancelled', 'withdrawn'],
]);
const inferred = {
  inquiry: 'Inquiry',
  scheduled: 'Scheduled',
  auditioned: 'Auditioned',
};

function localInstant(zone: string, date?: string, time?: string) {
  return date
    ? Temporal.PlainDate.from(date)
        .toZonedDateTime({ timeZone: zone, ...(time && { plainTime: time }) })
        .toInstant()
    : undefined;
}

function prepareRow(
  input: StageInput,
  row: MondayAuditionItem,
  seasonId: ExternalKey,
) {
  const zone = input.org.timeZone;
  const scheduled = localInstant(zone, row.auditionDate, row.auditionTime);
  const inquired = localInstant(zone, row.inquiryDate);
  const stage = !scheduled
    ? 'inquiry'
    : Temporal.Instant.compare(scheduled, input.importedAt) < 0
      ? 'auditioned'
      : 'scheduled';
  return {
    row,
    seasonId,
    stage,
    fields: {
      ...(inquired && { inquiredAt: inquired.toString() }),
      ...(scheduled && { scheduledAt: scheduled.toString() }),
      ...(row.auditionNotes && { auditionNotes: row.auditionNotes }),
    },
  } as const;
}

type Prepared = ReturnType<typeof prepareRow>;

function mapStages(
  input: StageInput,
  sourceId: string,
  rows: Prepared[],
  writes: PlannedWrite[],
) {
  const labels = new Set<string>();
  const dates = new Map<Prepared['stage'], ExternalKey>();
  const names = new Set<string>();
  for (const { row, stage } of rows) {
    if (row.result) labels.add(row.result.label);
    else if (!dates.has(stage)) {
      const key = { sourceId, type: 'import.audition_stage', id: stage };
      const name = inferred[stage];
      dates.set(stage, key);
      names.add(name);
      writes.push({
        op: 'audition_stage_def.upsert',
        key,
        input: { name, category: stage },
      });
    }
  }
  const choices = [...labels].map((label) => {
    const key = catalogKey(sourceId, 'monday.audition_result', label);
    const id = identityKey(key);
    const category = known.get(label);
    const fallback = {
      name: AuditionStageName.safeParse(label).data ?? 'Other',
      category: category ?? (/offer/iu.test(label) ? 'accepted' : 'auditioned'),
    } as const;
    const selected = input.savedDecision?.(resultLabel, id, label) ?? fallback;
    return { label, key, id, fallback, selected, blocking: !category };
  });
  const byName = Map.groupBy(choices, (c) => c.selected.name);
  const results = new Map<string, ExternalKey>();
  for (const { label, key, id, fallback, selected, blocking } of choices) {
    const conflict =
      names.has(selected.name) || byName.get(selected.name)?.length !== 1;
    const value = input.decide(resultLabel, {
      subjectKey: id,
      subject: label,
      proposal: { label, ...(conflict && { conflictingName: selected.name }) },
      defaultValue: fallback,
      blocking,
      reopen: conflict,
      sortKey: key.id,
    });
    if (conflict) continue;
    results.set(label, key);
    writes.push({ op: 'audition_stage_def.upsert', key, input: value });
  }
  return { dates, results };
}

function mapFields(
  input: StageInput,
  sourceId: string,
  writes: PlannedWrite[],
) {
  const fields = input.decide(customFields, {
    subjectKey: identityKey({
      sourceId,
      type: customFields.kind,
      id: 'default',
    }),
    subject: 'default',
    proposal: defaults,
    defaultValue: defaults,
    blocking: false,
    sortKey: 'default',
  });
  for (const [key, field] of Object.entries(fields)) {
    if (field.action === 'drop') continue;
    writes.push({
      op: 'custom_field_def.upsert',
      key: { sourceId, type: 'import.custom_field', id: key },
      input: {
        key,
        label: field.label,
        entity: 'org_person',
        type: 'text',
        dataClass: 'personal',
        visibility: 'admins',
        memberEditable: false,
      },
    });
  }
  return fields;
}

/** An explicitly merged applicant can have several seasons. Prefer the
 * newest nonblank value of each field, using the same dates as identity. */
function mapProfile(rows: Prepared[], fields: Fields) {
  const ordered = rows
    .map(({ row }) => row)
    .sort(
      (a, b) =>
        (auditionContactDate(b) ?? '').localeCompare(
          auditionContactDate(a) ?? '',
        ) || a.itemId.localeCompare(b.itemId),
    );
  const bio = ordered.find((r) => r.bio)?.bio;
  const website =
    fields.website.action === 'field' &&
    ordered.find((r) => r.website)?.website;
  const heard =
    fields.heard_about.action === 'field' &&
    ordered.find((r) => r.heardAbout)?.heardAbout;
  if (!bio && !website && !heard) return;
  return {
    ...(bio && { bio }),
    custom: {
      ...(website && { website }),
      ...(heard && { heard_about: heard }),
    },
  };
}

export const auditionsStage = defineStage({
  name: 'auditions',
  after: ['structure'],
  kinds: auditionReviews,
  run(input) {
    const source = input.sources.find((s) => s.connector === 'monday');
    const writes: PlannedWrite[] = [];
    if (!source) return Promise.resolve({ writes });
    const { people } = input.prior<PeopleResult>('people');
    const structure = input.prior<StructureResult>('structure');
    const groups = mapGroups(input, source.id, people, structure);
    const applicants = people
      .map(({ cluster, auditions }) => ({
        orgPersonId: cluster.primaryKey,
        rows: auditions.flatMap((row) => {
          const season = groups.get(row.groupTitle);
          return season ? [prepareRow(input, row, season)] : [];
        }),
      }))
      .filter(({ rows }) => rows.length);
    if (!applicants.length) return Promise.resolve({ writes });
    const { dates, results } = mapStages(
      input,
      source.id,
      applicants.flatMap((p) => p.rows),
      writes,
    );
    const fields = mapFields(input, source.id, writes);
    for (const { rows, orgPersonId } of applicants) {
      const profile = mapProfile(rows, fields);
      if (profile)
        writes.push({
          op: 'org_person.profile_import',
          key: null,
          input: required(applicantProfileInput.safeParse(profile).data),
          refs: { orgPersonId },
        });
      for (const { row, seasonId, stage, fields } of rows) {
        const auditionStageDefId = row.result
          ? results.get(row.result.label)
          : dates.get(stage);
        if (!auditionStageDefId) continue; // A conflicting name awaits review.
        const sectionId =
          row.voicePart && structure.sections.monday.get(row.voicePart.label);
        writes.push({
          op: 'audition.upsert',
          key: { sourceId: source.id, type: 'monday.audition', id: row.itemId },
          input: required(auditionInput.safeParse(fields).data),
          refs: {
            orgPersonId,
            ensembleId: structure.ensemble,
            seasonId,
            auditionStageDefId,
            ...(sectionId && { sectionId }),
          },
        });
      }
    }
    return Promise.resolve({ writes });
  },
});
