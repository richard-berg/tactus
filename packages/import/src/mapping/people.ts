import {
  ChoirGeniusAccount,
  ChoirGeniusRecords,
  MondayAuditionItem,
  MondayRecords,
  MondayRosterItem,
  ProfileFields,
  type ExternalKey,
  type MondayBoard,
} from '@tactus/domain';
import { z } from 'zod';
import {
  defineStage,
  ImportError,
  type PlannedWrite,
  type StageInput,
} from '../framework/index.ts';
import {
  defineCandidateProvider,
  identityKey,
  normalizeEmail,
  PersonCandidate,
  type IdentityCluster,
  type IdentityResult,
} from '../identity/index.ts';
import { countryCode } from './country.ts';
import {
  mapSeasons,
  seasonReview,
  seasonStart,
  type SeasonCalendar,
  type MappedSeason,
} from './seasons.ts';

export function required<T>(value: T | undefined): T {
  if (value === undefined) throw new ImportError('unexpected_response');
  return value;
}

function accountKey(sourceId: string, accountId: string): ExternalKey {
  return { sourceId, type: 'cg.account', id: accountId };
}

function mondayKey(sourceId: string, itemId: string): ExternalKey {
  return { sourceId, type: 'monday.item', id: itemId };
}

export function auditionContactDate(row: MondayAuditionItem) {
  return row.auditionDate ?? row.inquiryDate;
}

function splitName(name: string) {
  const displayName = name.trim();
  const split = displayName.lastIndexOf(' ');
  return split <= 0
    ? { givenName: displayName }
    : {
        givenName: displayName.slice(0, split).trimEnd(),
        familyName: displayName.slice(split + 1),
      };
}

export type RosterBoard = MondayBoard & { seasonLabel: string; year: number };

async function mondayBoards(input: StageInput) {
  const boards: RosterBoard[] = [];
  const auditions: MondayBoard[] = [];
  const source = input.sources.find((s) => s.connector === 'monday');
  if (source) {
    for await (const board of input.snapshot.read(
      source.id,
      MondayRecords,
      'monday.board',
    )) {
      if (board.role === 'auditions') auditions.push(board);
      if (board.role !== 'roster') continue;
      const seasonLabel = required(board.seasonLabel);
      const year = Number(
        required(/^(\d{4})(?:-\d{2}(?:\d{2})?)?$/u.exec(seasonLabel)?.[1]),
      );
      boards.push({ ...board, seasonLabel, year });
    }
  }
  boards.sort((a, b) => a.year - b.year || a.boardId.localeCompare(b.boardId));
  return { boards, auditions };
}

function mondayCandidate(
  row: MondayRosterItem | MondayAuditionItem,
  sourceId: string,
  precedence: number,
) {
  return {
    key: mondayKey(sourceId, row.itemId),
    exclusiveGroup: 'monday.board/' + row.boardId,
    displayName: row.name.trim(),
    ...splitName(row.name),
    emails: row.email ? [row.email] : [],
    precedence,
    emailPrecedence: precedence,
  };
}

/** Construct per snapshot. The board ordinal belongs to the board, not to
 * the item's ID, which can be unrelated to the season. */
export async function peopleProviders(input: StageInput) {
  const { boards } = await mondayBoards(input);
  const ordinals = new Map(boards.map((b, i) => [b.boardId, i]));
  return [
    defineCandidateProvider({
      sourceKind: 'choirgenius',
      recordKind: 'choirgenius.account',
      toCandidate(record, source) {
        const account = ChoirGeniusAccount.parse(record);
        return {
          key: accountKey(source.id, account.accountId),
          exclusiveGroup: 'cg.account',
          displayName: account.displayName,
          givenName: account.givenName,
          familyName: account.familyName,
          emails: account.emails,
          precedence: 300,
          context: 'ChoirGenius',
        };
      },
    }),
    defineCandidateProvider({
      sourceKind: 'monday',
      recordKind: 'monday.roster_item',
      toCandidate(record, source) {
        const row = MondayRosterItem.parse(record);
        const ordinal = required(ordinals.get(row.boardId));
        return {
          ...mondayCandidate(row, source.id, 200 + ordinal),
          continuityGroup: 'monday.roster',
          context: 'Monday roster ' + required(boards[ordinal]).seasonLabel,
        };
      },
    }),
    defineCandidateProvider({
      sourceKind: 'monday',
      recordKind: 'monday.audition_item',
      toCandidate(record, source) {
        const row = MondayAuditionItem.parse(record);
        return {
          ...mondayCandidate(row, source.id, 100),
          contactDate: auditionContactDate(row),
          context: 'Monday auditions',
        };
      },
    }),
  ];
}

export interface MappedPerson {
  cluster: IdentityCluster;
  /** Primary CG account first, then the cluster's stable external-key order. */
  accounts: ChoirGeniusAccount[];
  /** Oldest approved season first, then stable board and item order. */
  roster: MondayRosterItem[];
  /** Same chronological order as roster, including merged rows per season. */
  bySeason: Map<MappedSeason, MondayRosterItem[]>;
  /** Kept in worker memory. Only the audition writer consumes the notes. */
  auditions: MondayAuditionItem[];
}

export interface PeopleResult {
  people: MappedPerson[];
  calendar: SeasonCalendar;
  boards: RosterBoard[];
  auditions: MondayBoard[];
}

/** The only dated contacts from these providers are auditions. Compare them
 * with this person's approved roster seasons after resolving season edits.
 * Keep the elected identity and its source order intact for all other uses. */
function reviewedContact({
  cluster,
  roster,
  bySeason,
}: MappedPerson): IdentityCluster {
  const latest = roster.at(-1);
  if (!latest) return cluster;
  // A repeated address takes its most recent roster date. Keep identity's
  // stable order for tied dates and the remaining audition and CG addresses.
  const rosterEnds = new Map<string, string>();
  let end = '';
  for (const [season, rows] of bySeason) {
    end = season.endsOn;
    for (const row of rows) {
      const email = row.email && normalizeEmail(row.email);
      if (email) rosterEnds.set(email, end);
    }
  }
  const later = cluster.datedContacts?.filter(({ date }) => date > end) ?? [];
  const contactName = later[0]?.displayName ?? latest.name;
  const byDate = (address: string) => rosterEnds.get(address) ?? '';
  const emails = new Set(later.flatMap((contact) => contact.emails));
  for (const email of cluster.emails.toSorted((a, b) =>
    byDate(b).localeCompare(byDate(a)),
  ))
    emails.add(email);
  const contact = { ...cluster, emails: [...emails] };
  if (contactName === cluster.displayName) delete contact.contactName;
  else contact.contactName = contactName;
  return contact;
}

function profile({ accounts, cluster }: MappedPerson): ProfileFields {
  const [account] = accounts;
  const email = cluster.emails[0];
  const fields = account
    ? {
        ...(account.givenName
          ? { givenName: account.givenName }
          : splitName(account.displayName)),
        ...(account.familyName && { familyName: account.familyName }),
        ...(account.nickname && { preferredName: account.nickname }),
        ...(account.pronouns && { pronouns: account.pronouns }),
        ...(account.phones[0] && { phone: account.phones[0] }),
        ...(account.birthday && { birthday: account.birthday }),
        ...(account.address && {
          address: {
            ...account.address,
            country: countryCode(account.address.country),
          },
        }),
      }
    : splitName(cluster.contactName ?? cluster.displayName);
  const parsed = ProfileFields.safeParse({
    ...fields,
    ...(email && { email }),
  });
  if (!parsed.success) throw new ImportError('unexpected_response');
  return parsed.data;
}

// Already-linked accounts and continuous rosters can have no match review.
// Restrict this supplemental, read-only item to the same personal fields.
const emailPreview = {
  kind: 'people.emails',
  proposal: PersonCandidate.pick({ displayName: true, emails: true }),
  value: z.literal('first'),
  valueFor: () => z.never(),
};

export const peopleStage = defineStage({
  name: 'people',
  after: ['identity'],
  // Prepare the reviewed board dates once for both downstream stages.
  kinds: [seasonStart, seasonReview, emailPreview],
  async run(input) {
    const identity = input.prior<IdentityResult>('identity');
    const people = new Map<string, MappedPerson>();
    for (const cluster of identity.clusters) {
      if (!cluster.skipped)
        people.set(cluster.clusterId, {
          cluster,
          accounts: [],
          roster: [],
          auditions: [],
          bySeason: new Map(),
        });
    }
    const accounts = new Map<string, ChoirGeniusAccount>();
    const { boards, auditions } = await mondayBoards(input);
    const ordinals = new Map(boards.map((b, i) => [b.boardId, i]));
    const ordinal = (row: MondayRosterItem) =>
      required(ordinals.get(row.boardId));
    const person = (key: ExternalKey) =>
      people.get(required(identity.clusterOf(key)).clusterId);
    const auditionGroups = new Set<string>();
    for (const source of input.sources) {
      if (source.connector === 'choirgenius') {
        for await (const account of input.snapshot.read(
          source.id,
          ChoirGeniusRecords,
          'choirgenius.account',
        )) {
          accounts.set(
            identityKey(accountKey(source.id, account.accountId)),
            account,
          );
        }
      } else {
        for await (const row of input.snapshot.read(
          source.id,
          MondayRecords,
          'monday.roster_item',
        )) {
          person(mondayKey(source.id, row.itemId))?.roster.push(row);
        }
        for await (const row of input.snapshot.read(
          source.id,
          MondayRecords,
          'monday.audition_item',
        )) {
          const applicant = person(mondayKey(source.id, row.itemId));
          if (!applicant) continue;
          applicant.auditions.push(row);
          auditionGroups.add(row.groupTitle);
        }
      }
    }
    const calendar = await mapSeasons(
      input,
      boards,
      required(input.sources[0]).id,
      auditionGroups,
    );
    const season = (row: MondayRosterItem) =>
      required(calendar.boardSeasons.get(row.boardId));
    const writes: PlannedWrite[] = [];
    for (const mapped of people.values()) {
      mapped.roster.sort(
        (a, b) =>
          season(a).startsOn.localeCompare(season(b).startsOn) ||
          ordinal(a) - ordinal(b) ||
          a.itemId.localeCompare(b.itemId),
      );
      mapped.bySeason = Map.groupBy(mapped.roster, season);
      mapped.cluster = reviewedContact(mapped);
      const {
        primaryKey,
        keys,
        clusterId,
        emails,
        displayName,
        needsEmailPreview,
      } = mapped.cluster;
      if (needsEmailPreview) {
        input.decide(emailPreview, {
          subjectKey: clusterId,
          subject: { displayName, emails },
          proposal: { displayName, emails },
          defaultValue: 'first',
          blocking: false,
          sortKey: clusterId,
        });
      }
      const aliases = keys.filter(
        (k) => identityKey(k) !== identityKey(primaryKey),
      );
      for (const key of [primaryKey, ...aliases]) {
        if (key.type === 'cg.account')
          mapped.accounts.push(required(accounts.get(identityKey(key))));
      }
      writes.push({
        op: 'org_person.upsert',
        key: primaryKey,
        aliases,
        input: profile(mapped),
      });
    }
    return {
      writes,
      data: {
        people: [...people.values()],
        calendar,
        boards,
        auditions,
      } satisfies PeopleResult,
    };
  },
});
