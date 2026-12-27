import { Temporal } from '@tactus/clock';
import type { SyntheticOrg } from '@tactus/synthetic';
import type { Vocabulary } from '../parser.ts';
import { ACCOUNTS, type Exchange } from './fake-cg.ts';

interface Term {
  value: number;
  label: string;
}

interface AccountRow {
  uid: string;
  DT_RowId: string;
  whole_name: string;
  first_name: string;
  last_name: string;
  nickname: string | null;
  pronouns: string | null;
  primary_email: string | null;
  voice_part: string | null;
  status: { value: string; label: string };
  roles: Term[];
  label: Term[];
  subgroup: Term[];
}

export interface FakeCgAccounts {
  rows: readonly AccountRow[];
  catalogs: Record<Vocabulary, readonly Term[]>;
  profiles: ReadonlyMap<string, string>;
  override: (request: Exchange, response: Response) => Response;
}

interface RangedAssignment {
  orgPersonId: string;
  validDuring: {
    from: Temporal.Instant | null;
    to: Temporal.Instant | null;
  };
}

function required<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('Missing synthetic fixture reference');
  }

  return value;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function html(body: string): Response {
  return new Response(body, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function field(label: string, items: readonly string[]): string {
  return `
    <div class="field">
      <div class="field-label">${escapeHtml(label)}</div>
      <div class="field-items">
        ${items.map((item) => `<div class="field-item">${item}</div>`).join('')}
      </div>
    </div>`;
}

function profile(person: SyntheticOrg['rows']['orgPerson'][number]): string {
  const contacts: string[] = [];

  if (person.phone) {
    contacts.push(
      `<i class="fa fa-phone-square"></i>` +
        `<em>${escapeHtml(person.phone)}</em> (Mobile)`,
    );
  }

  const birthday = person.birthday
    ? field('Birthday:', [escapeHtml(person.birthday.toString())])
    : '';

  return `<main>${field('Contact:', contacts)}${birthday}</main>`;
}

function vocabularyIndex(): string {
  const names = ['label', 'subgroup', 'voice_part', 'event_type', 'pronouns'];

  return `
    <table>
      <thead>
        <tr><th>Name</th><th>Description</th><th>Actions</th></tr>
      </thead>
      <tbody>
        ${names
          .map(
            (name) => `
              <tr>
                <td>${name}</td>
                <td>Synthetic vocabulary</td>
                <td>
                  <a href="/settings/vocabs/${name}">manage terms</a>
                </td>
              </tr>`,
          )
          .join('')}
      </tbody>
    </table>`;
}

function catalog(vocabulary: Vocabulary, terms: readonly Term[]): string {
  const rows = terms.map(({ value, label }) => {
    const id = String(value);

    return `
      <tr>
        <td>
          <a href="/taxonomy/term/${id}">${escapeHtml(label)} (term_${id})</a>
        </td>
        <td><select><option selected>0</option></select></td>
        <td>
          <a href="/taxonomy/term/${id}/edit?destination=settings/vocabs/${vocabulary}">
            edit
          </a>
        </td>
      </tr>`;
  });

  return `
    <table>
      <thead>
        <tr><th>Name</th><th>Weight</th><th>Operations</th></tr>
      </thead>
      <tbody>
        ${
          rows.length > 0
            ? rows.join('')
            : '<tr><td colspan="3">No terms available. Add term.</td></tr>'
        }
      </tbody>
    </table>`;
}

function terms(
  source: readonly { id: string; name: string }[],
  firstId: number,
): Map<string, Term> {
  const result = new Map<string, Term>();

  for (const [index, entry] of source.entries()) {
    result.set(entry.id, {
      value: firstId + index,
      label: entry.name,
    });
  }

  return result;
}

// Project the generated plan's half-open ranges at its own anchor.
// The supplied generator uses validDuring for ranged assignments.
function assignments<T extends RangedAssignment>(
  source: readonly T[],
  anchor: Temporal.Instant,
  termFor: (assignment: T) => Term,
): Map<string, Term[]> {
  const byPerson = new Map<string, Map<number, Term>>();

  for (const assignment of source) {
    const { from, to } = assignment.validDuring;

    if (from !== null && Temporal.Instant.compare(from, anchor) > 0) continue;
    if (to !== null && Temporal.Instant.compare(anchor, to) >= 0) continue;

    const term = termFor(assignment);
    const current =
      byPerson.get(assignment.orgPersonId) ?? new Map<number, Term>();

    current.set(term.value, term);
    byPerson.set(assignment.orgPersonId, current);
  }

  const result = new Map<string, Term[]>();

  for (const [id, current] of byPerson) {
    result.set(id, [...current.values()]);
  }

  return result;
}

function accountPage(request: Exchange, rows: readonly AccountRow[]): Response {
  const fields = new URLSearchParams(request.body);
  const draw = fields.get('draw');
  const start = fields.get('start');

  if (
    fields.get('class') !== 'AccountAccessTable' ||
    fields.get('search[value]') !== 'status="@any"' ||
    fields.get('length') !== '100' ||
    draw === null ||
    !/^\d+$/u.test(draw) ||
    start === null ||
    !/^\d+$/u.test(start) ||
    !Number.isSafeInteger(Number(draw)) ||
    !Number.isSafeInteger(Number(start))
  ) {
    return new Response(null, { status: 400 });
  }

  const offset = Number(start);

  return Response.json({
    draw: Number(draw),
    recordsTotal: String(rows.length),
    recordsFiltered: String(rows.length),
    data: rows.slice(offset, offset + 100),
  });
}

/**
 * Only linked OrgPersons have CG accounts.
 * Manual groups become labels, positions become subgroups, and role
 * assignments retain their role names. Only leaf sections are voice parts.
 * Decimal source IDs are deterministic within the generated plan.
 */
export function renderChoirGeniusAccounts(org: SyntheticOrg): FakeCgAccounts {
  const { rows: plan, anchor } = org;

  const labels = terms(plan.personGroup, 940001);
  const subgroups = terms(plan.position, 930001);
  const voices = terms(
    plan.section.filter((section) => section.parentSectionId !== null),
    970001,
  );

  const roleNames = [
    ...new Set(plan.roleAssignment.map((assignment) => assignment.role)),
  ].sort();

  const roles = terms(
    roleNames.map((name) => ({ id: name, name })),
    920001,
  );

  const labelsByPerson = assignments(plan.groupMembership, anchor, (entry) =>
    required(labels.get(entry.groupId)),
  );

  const subgroupsByPerson = assignments(plan.positionHolder, anchor, (entry) =>
    required(subgroups.get(entry.positionId)),
  );

  const rolesByPerson = assignments(plan.roleAssignment, anchor, (entry) =>
    required(roles.get(entry.role)),
  );

  const voicesByPerson = assignments(plan.sectionAssignment, anchor, (entry) =>
    required(voices.get(entry.sectionId)),
  );

  const rows: AccountRow[] = [];
  const profiles = new Map<string, string>();

  for (const [index, person] of plan.orgPerson.entries()) {
    if (person.personId === null) continue;

    const uid = String(910001 + index);
    const currentVoices = voicesByPerson.get(person.id) ?? [];

    if (currentVoices.length > 1) {
      throw new Error('Multiple current synthetic voice parts');
    }

    rows.push({
      uid,
      DT_RowId: uid,
      whole_name: [person.givenName, person.familyName]
        .filter(Boolean)
        .join(' '),
      first_name: person.givenName,
      last_name: person.familyName ?? '',
      nickname: person.preferredName,
      pronouns: person.pronouns,
      primary_email: person.email,
      voice_part: currentVoices[0]?.label ?? null,
      status: { value: '1', label: 'Active' },
      roles: rolesByPerson.get(person.id) ?? [],
      label: labelsByPerson.get(person.id) ?? [],
      subgroup: subgroupsByPerson.get(person.id) ?? [],
    });

    profiles.set(uid, profile(person));
  }

  const catalogs: Record<Vocabulary, readonly Term[]> = {
    label: [...labels.values()],
    subgroup: [...subgroups.values()],
    voice_part: [...voices.values()],
  };

  const pages = new Map<string, string>([
    ['/settings/vocabs', vocabularyIndex()],
    ['/settings/vocabs/label', catalog('label', catalogs.label)],
    ['/settings/vocabs/subgroup', catalog('subgroup', catalogs.subgroup)],
    ['/settings/vocabs/voice_part', catalog('voice_part', catalogs.voice_part)],
  ]);

  return {
    rows,
    profiles,
    catalogs,

    override(request, response) {
      // Preserve the fake's authentication redirects and transport failures.
      // Catalog routes otherwise reach Hono's default 404.
      if (!response.ok && response.status !== 404) return response;

      const path = request.url.pathname;

      if (request.method === 'POST' && path === ACCOUNTS) {
        return accountPage(request, rows);
      }

      if (request.method !== 'GET') return response;

      const page = pages.get(path);
      if (page !== undefined) return html(page);

      const uid = /^\/user\/([0-9]+)$/u.exec(path)?.[1];
      if (uid === undefined) return response;

      const body = profiles.get(uid);

      return body === undefined
        ? new Response(null, { status: 404 })
        : html(body);
    },
  };
}
