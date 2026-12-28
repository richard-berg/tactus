import { Temporal } from '@tactus/clock';
import type { SyntheticOrg } from '@tactus/synthetic';
import type { Report, Vocabulary } from '../parser.ts';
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

function catalog(
  vocabulary: Vocabulary | 'event_type',
  terms: readonly Term[],
): string {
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

interface ScheduleEvent {
  id: string;
  type: string;
  title: string;
  start: string;
  end: string;
  listingOnly?: boolean;
}

export interface FakeCgSchedule {
  accounts: FakeCgAccounts;
  types: Term[];
  events: ScheduleEvent[];
  grids: Record<Report, Map<string, Map<string, string>>>;
  mode: 'closed' | 'half-open';
  respond(
    request: Exchange,
    response: Response,
    sessionNumber: number,
  ): Response;
}

function fromWire(value: string | null) {
  if (value === null || !/^\d\d-\d\d-\d{4}$/u.test(value))
    throw new Error('Missing filter date');
  return value.slice(6) + '-' + value.slice(0, 5);
}

function displayDate(event: ScheduleEvent) {
  return event.start.slice(5, 10) + '-' + event.start.slice(0, 4);
}

function csv(
  schedule: FakeCgSchedule,
  report: Report,
  fields: URLSearchParams,
) {
  const start = fromWire(fields.get('range_start[date]'));
  const end = fromWire(fields.get('range_end[date]'));
  const events = schedule.events.filter((event) => {
    const d = event.start.slice(0, 10);
    return (
      !event.listingOnly &&
      event.type === fields.get('event_type[]') &&
      d >= start &&
      (schedule.mode === 'closed' ? d <= end : d < end)
    );
  });
  const lines = [
    ['whole_name', ...events.map((e) => e.id)],
    ['', ...events.map((e) => e.title)],
    ['', ...events.map(displayDate)],
  ];
  for (const [name, cells] of schedule.grids[report]) {
    lines.push([name, ...events.map((e) => cells.get(e.id) ?? '')]);
  }
  function quote(s: string) {
    return /[,"\n\r]/u.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  }
  return new Response(
    '\n' + lines.map((line) => line.map(quote).join(',')).join('\r') + '\r',
    {
      headers: { 'content-type': 'application/csv' },
    },
  );
}

function serveSchedule(
  schedule: FakeCgSchedule,
  request: Exchange,
  response: Response,
  sessionNumber: number,
) {
  if (!response.ok && response.status !== 404) return response;
  const path = request.url.pathname;
  const fields = new URLSearchParams(request.body);
  if (path === ACCOUNTS && fields.get('class') === 'ManageEventsTable') {
    const from = fromWire(fields.get('search[value]')?.slice(6) ?? null);
    const items = schedule.events.filter((e) => e.start.slice(0, 10) > from);
    const start = Number(fields.get('start'));
    const data = items
      .slice(start, start + Number(fields.get('length')))
      .map((e) => ({
        event_id: e.id,
        DT_RowId: e.id,
        label: e.title,
        event_type: e.type,
        start: e.start,
        end: e.end,
        date:
          displayDate(e) +
          (e.start.endsWith('00:00:00') ? '' : ' 9:00am to 10:00am'),
      }));
    return Response.json({
      draw: Number(fields.get('draw')),
      recordsFiltered: String(items.length),
      recordsTotal: String(schedule.events.length),
      data,
    });
  }
  if (path === '/settings/vocabs/event_type')
    return html(catalog('event_type', schedule.types));
  const report =
    path === '/report/attendance_grid_report'
      ? 'attendance'
      : path === '/report/attendance_grid_forecast_report'
        ? 'forecast'
        : undefined;
  if (report === undefined)
    return schedule.accounts.override(request, response);
  const formId =
    report === 'attendance'
      ? 'g4event_attendance_grid_report_filter'
      : 'g4event_attendance_grid_forecast_report_filter';
  const hidden = {
    form_id: formId,
    form_build_id: report + '-build',
    form_token: report + '-token-' + String(sessionNumber),
  };
  if (request.method === 'GET') {
    return html(
      '<form id="' +
        formId.replaceAll('_', '-') +
        '" method="post">' +
        '<select name="sets[]"><option value="g4account::public::public">All accounts</option></select>' +
        '<select name="event_type[]">' +
        schedule.types
          .map(
            (t) =>
              '<option value="' +
              String(t.value) +
              '">' +
              escapeHtml(t.label) +
              '</option>',
          )
          .join('') +
        '</select>' +
        Object.entries(hidden)
          .map(
            ([k, v]) =>
              '<input type="hidden" name="' + k + '" value="' + v + '">',
          )
          .join('') +
        '</form>',
    );
  }
  if (
    Object.entries(hidden).some(([k, v]) => fields.get(k) !== v) ||
    fields.get('export') !== 'Export' ||
    fields.get('show_all_events') !== '1' ||
    fields.get('sets[]') !== 'g4account::public::public' ||
    fields.getAll('event_type[]').length !== 1
  ) {
    return new Response(null, { status: 400 });
  }
  return csv(schedule, report, fields);
}

export function renderChoirGeniusSchedule(org: SyntheticOrg): FakeCgSchedule {
  const accounts = renderChoirGeniusAccounts(org);
  const types = terms(org.rows.eventType, 950001);
  const eventIds = new Map<string, string>();
  const events = org.rows.event.map((event, i) => {
    const id = String(960001 + i);
    eventIds.set(event.id, id);
    const local = (instant: Temporal.Instant) =>
      instant
        .toZonedDateTimeISO(event.timeZone)
        .toPlainDateTime()
        .toString({ smallestUnit: 'second' })
        .replace('T', ' ');
    return {
      id,
      title: event.title,
      type: String(required(types.get(event.eventTypeId)).value),
      start: local(event.startsAt),
      end: local(event.endsAt),
    };
  });
  const people = new Map(
    org.rows.orgPerson.map((p) => [
      p.id,
      [p.givenName, p.familyName].filter(Boolean).join(' '),
    ]),
  );
  function grid() {
    return new Map(
      [...people.values()].map((name) => [name, new Map<string, string>()]),
    );
  }
  const grids = { attendance: grid(), forecast: grid() };
  const marks = new Map(
    org.rows.attendanceValueDef.map((d) => [d.id, d.category]),
  );
  const attendanceCodes = new Map([
    ['present', '1'],
    ['partial', '0.5'],
    ['absent', '0'],
  ]);
  const forecastCodes = new Map([
    ['yes', '1'],
    ['maybe', '0.5'],
    ['no', '0'],
    ['virtual', 'v'],
  ]);
  for (const mark of org.rows.attendance) {
    const category = required(marks.get(mark.attendanceValueDefId));
    if (category === 'excused') continue;
    const cells = required(
      grids.attendance.get(required(people.get(mark.orgPersonId))),
    );
    cells.set(
      required(eventIds.get(mark.eventId)),
      required(attendanceCodes.get(category)),
    );
  }
  for (const answer of org.rows.rsvp) {
    // CG has no partial RSVP. Never recast one as a maybe.
    if (answer.value === 'partial') continue;
    const cells = required(
      grids.forecast.get(required(people.get(answer.orgPersonId))),
    );
    cells.set(
      required(eventIds.get(answer.eventId)),
      required(forecastCodes.get(answer.value)),
    );
  }
  return {
    accounts,
    types: [...types.values()],
    events,
    grids,
    mode: 'half-open',
    respond(request, response, sessionNumber) {
      return serveSchedule(this, request, response, sessionNumber);
    },
  };
}
