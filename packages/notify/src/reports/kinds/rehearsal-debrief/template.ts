import { schema } from '@tactus/db';
import {
  HexColor,
  type RehearsalDebrief,
  type PersonRef,
} from '@tactus/domain';
import { defineCatalog, field } from '../../../templates/catalogs/index.ts';

const {
  event,
  eventType,
  production,
  section,
  orgPerson,
  rsvp,
  attendance,
  attendanceValueDef: value,
  rosterStateDef,
  rosterEventOverride,
  escalationLadder,
  escalationStep,
} = schema;
const roster = [rosterStateDef.category, rosterEventOverride.category];
const marks = [
  attendance.attendanceValueDefId,
  value.category,
  value.flagInDebrief,
];
const points = [
  ...marks,
  value.credit,
  rsvp.value,
  event.weightOverride,
  eventType.defaultWeight,
];
const risk = [
  ...roster,
  ...points,
  escalationLadder.atRiskThreshold,
  escalationLadder.atRiskCountsProjected,
];
const person = [
  field('orgPersonId', 'Member page ID', [orgPerson.id]),
  field('displayName', 'Display name', [
    orgPerson.preferredName,
    orgPerson.givenName,
    orgPerson.familyName,
  ]),
  field('section', 'Section name', [section.name]),
];
const step = [
  field('step', 'Step reached', [
    ...points,
    escalationStep.threshold,
    escalationStep.name,
  ]),
  field('top', 'Highest step', [escalationStep.position], 'boolean'),
];
const table = (key: string) => {
  const counts = key === 'tonight' ? [...roster, ...marks] : risk;
  const cells = {
    ...field('cells', 'Counts', counts, 'list'),
    item: [field('count', 'Count', counts, 'number')],
  };
  return [
    {
      ...field(
        key + '.headers',
        'Column labels',
        [value.name, value.flagInDebrief],
        'list',
      ),
      item: [field('label', 'Column label', [value.name])],
    },
    {
      ...field(
        key + '.rows',
        'Sections',
        [section.sortOrder, section.parentSectionId],
        'list',
      ),
      item: [
        field('name', 'Section name', [section.name]),
        field('color', 'Section swatch', [section.color]),
        cells,
      ],
    },
    { ...cells, path: key + '.totals' },
  ];
};
export const catalog = defineCatalog('report:rehearsal_debrief', 1, [
  field('event.title', 'Event name', [event.title]),
  field('event.startsAt', 'Event start', [event.startsAt], 'instant'),
  field('event.timeZone', 'Event zone', [event.timeZone]),
  field('app.url', 'Organization home page'),
  ...table('tonight'),
  {
    ...field('absences', 'Absences', [...roster, ...marks], 'list'),
    item: [
      ...person,
      ...step,
      field('kind', 'Absence label', [
        rsvp.value,
        rsvp.answerChangedAt,
        rsvp.answerImported,
        rsvp.source,
        rsvp.recordedAt,
      ]),
      field('pointsAfter', 'Running points', points),
      field('ordinal', 'Use an ordinal', points, 'boolean'),
    ],
  },
  field(
    'hasUnscoredAbsences',
    'Absences shown only in counts',
    [
      ...roster,
      ...marks,
      event.startsAt,
      event.endsAt,
      escalationLadder.scope,
      escalationLadder.windowDays,
    ],
    'boolean',
  ),
  field(
    'hasUnmarked',
    'Missing attendance marks',
    [...roster, ...marks],
    'boolean',
  ),
  {
    ...field(
      'guidance',
      'Reached steps',
      [escalationStep.position, escalationStep.threshold],
      'list',
    ),
    item: [
      field('name', 'Step', [escalationStep.name]),
      field('guidance', 'Policy guidance', [escalationStep.guidance]),
    ],
  },
  {
    ...field('flagged', 'Flagged lists', marks, 'list'),
    item: [
      field('name', 'Value name', [value.name]),
      {
        ...field('people', 'People with this mark', marks, 'list'),
        item: person,
      },
    ],
  },
  {
    ...field(
      'unexpectedMarks',
      'Marks outside roster',
      [...marks, ...roster],
      'list',
    ),
    item: [...person, field('valueName', 'Value name', [value.name])],
  },
  field('production.name', 'Production name', [production.name]),
  field('production.start', 'Span start', [event.startsAt], 'instant'),
  field('production.end', 'Span end', [event.endsAt], 'instant'),
  field('production.scope', 'Risk scope', [escalationLadder.scope]),
  field(
    'production.days',
    'Window length',
    [escalationLadder.windowDays],
    'number',
  ),
  ...table('production'),
  { ...field('candidates', 'Candidates', roster, 'list'), item: person },
  {
    ...field('atRisk', 'People at risk', risk, 'list'),
    item: [
      ...person,
      ...step,
      field('pointsTotal', 'Total including projections', points),
      field('pointsSoFar', 'Points so far', points),
      field('flaggedCount', 'Flagged marks', marks, 'number'),
    ],
  },
]);

export function templateData(
  report: RehearsalDebrief,
  appUrl: string,
  topStep: number,
) {
  const { event, sections, production, tonight, scope } = report;
  const byId = new Map(sections.map((s) => [s.sectionId, s]));
  const ref = (p: PersonRef) => ({
    orgPersonId: p.orgPersonId,
    displayName: p.displayName,
    section: byId.get(p.sectionId)?.name,
  });
  const scored = (
    p:
      | RehearsalDebrief['absences'][number]
      | RehearsalDebrief['production']['atRisk'][number],
  ) => ({
    ...ref(p),
    step: p.step?.name ?? '',
    top: p.step?.position === topStep,
  });
  const cells = (counts: number[]) => counts.map((count) => ({ count }));
  const row = (sectionId: string | null, counts: number[]) => {
    const s = byId.get(sectionId);
    return {
      name: s?.name,
      color: s?.color ? HexColor.parse(s.color) : '',
      cells: cells(counts),
    };
  };
  const ordered = (counts: Record<string, number>) =>
    tonight.columns.map((c) => counts[c.key] ?? 0);
  return {
    event,
    app: { url: appUrl },
    tonight: {
      headers: tonight.columns,
      rows: tonight.rows.map((r) => row(r.sectionId, ordered(r.counts))),
      totals: cells(ordered(tonight.totals)),
    },
    absences: report.absences.map((p) => ({
      ...scored(p),
      kind: 'debrief.' + p.kind,
      pointsAfter: p.pointsAfter,
      ordinal: /^[1-9][0-9]*$/.test(p.pointsAfter) && p.pointsAfter !== '1',
    })),
    hasUnscoredAbsences: report.absenceNotice !== null,
    hasUnmarked: report.hasUnmarked,
    guidance: report.guidance,
    flagged: report.flagged
      .filter((f) => f.people.length)
      .map((f) => ({ name: f.name, people: f.people.map(ref) })),
    unexpectedMarks: report.unexpectedMarks.map((p) => ({
      ...ref(p),
      valueName: p.valueName,
    })),
    production: {
      name: event.productionName,
      start: production.spanStart,
      end: production.spanEnd,
      scope: 'debrief.scope.' + scope.kind,
      days: scope.windowDays ?? 0,
      headers: [{ label: 'debrief.onRoster' }, { label: 'debrief.atRisk' }],
      rows: production.rows.map((r) =>
        row(r.sectionId, [r.onRoster, r.atRisk]),
      ),
      totals: cells([production.onRosterTotal, production.atRisk.length]),
    },
    candidates: production.candidates.map(ref),
    atRisk: production.atRisk.map((p) => ({
      ...scored(p),
      pointsTotal: p.pointsTotal,
      pointsSoFar: p.pointsSoFar,
      flaggedCount: p.flaggedCount,
    })),
  };
}

const subject =
  "{% assign when = event.startsAt | date_local:'date', event.timeZone %}{{ 'debrief.subject' | t: title:event.title, date:when }}";
const cycle =
  "{% assign start = production.start | date_local:'date', event.timeZone %}{% assign finish = production.end | date_local:'date', event.timeZone %}{{ 'debrief.production' | t: name:production.name, start:start, end:finish }}";
const label = (key: string) => "{{ 'debrief." + key + "' | t }}";
const cell = 'style="border-bottom:1px solid #ddd;padding:6px;text-align:left"';

// Both parts share the same sections, order and labels. Use semantic markup
// for HTML, keeping every dynamic value inside the system renderer.
function body(html: boolean) {
  const heading = (value: string) =>
    html
      ? '<h2 style="font-size:18px">' + value + '</h2>'
      : '\n' + value + '\n';
  const line = (value: string) =>
    html ? '<p>' + value + '</p>' : value + '\n';
  const list = (key: string, title: string, detail: string, item = 'p') => {
    const items = `{% for ${item} in ${key} %}${html ? '<li>' + detail + '</li>' : '- ' + detail + '\n'}{% endfor %}`;
    return `{% if ${key} != empty %}${title ? heading(title) : ''}${html ? '<ul>' + items + '</ul>' : items}{% endif %}`;
  };
  const counts = (key: 'tonight' | 'production') => {
    const headers =
      key === 'tonight' ? '{{ col.label }}' : '{{ col.label | t }}';
    if (!html)
      return `${label('section')}{% for col in ${key}.headers %} | ${headers}{% endfor %}
{% for row in ${key}.rows %}{{ row.name }}{% for c in row.cells %} | {{ c.count }}{% endfor %}
{% endfor %}${label('total')}{% for c in ${key}.totals %} | {{ c.count }}{% endfor %}
`;
    return `<table style="width:100%;border-collapse:collapse;font-size:14px">
<thead><tr><th scope="col" ${cell}>${label('section')}</th>{% for col in ${key}.headers %}<th scope="col" ${cell}>${headers}</th>{% endfor %}</tr></thead>
<tbody>{% for row in ${key}.rows %}<tr><th scope="row" ${cell}>{% if row.color != '' %}<span style="display:inline-block;width:10px;height:10px;background-color:{{ row.color }}"></span> {% endif %}{{ row.name }}</th>{% for c in row.cells %}<td ${cell}>{{ c.count }}</td>{% endfor %}</tr>{% endfor %}</tbody>
<tfoot><tr><th scope="row" ${cell}>${label('total')}</th>{% for c in ${key}.totals %}<td ${cell}>{{ c.count }}</td>{% endfor %}</tr></tfoot>
</table>`;
  };
  const name =
    (html
      ? '<a href="{{ app.url }}/people/{{ p.orgPersonId }}">{{ p.displayName }}</a>'
      : '{{ p.displayName }}') + ' ({{ p.section }})';
  const emphasis = html
    ? '<strong{% if p.top %} style="background-color:#ffe88a;color:#111"{% endif %}>{{ p.step }}</strong>'
    : '{{ p.step }}';
  const reached = "{% if p.step != '' %} — " + emphasis + '{% endif %}';
  const ordinal =
    "{% if p.ordinal %} — {{ 'debrief.ordinal' | t: n:p.pointsAfter }}{% elsif p.pointsAfter != '1' %} — {{ 'debrief.points' | t: points:p.pointsAfter }}{% endif %}";
  return [
    html
      ? `<div style="max-width:600px;margin:auto;font-family:sans-serif"><h1 style="font-size:22px">${subject}</h1>`
      : subject + '\n\n',
    counts('tonight'),
    '{% if hasUnscoredAbsences %}' +
      line(label('unscoredAbsences')) +
      '{% endif %}',
    list(
      'absences',
      label('absences'),
      name + ' — {{ p.kind | t }}' + ordinal + reached,
    ),
    '{% if hasUnmarked %}' + line(label('unmarked')) + '{% endif %}',
    list('guidance', label('guidance'), '{{ p.name }} — {{ p.guidance }}'),
    '{% for group in flagged %}' +
      list('group.people', '{{ group.name }}', name) +
      '{% endfor %}',
    list('unexpectedMarks', label('unexpected'), name + ' — {{ p.valueName }}'),
    '{% if production.rows != empty or candidates != empty %}',
    heading(cycle),
    line('{{ production.scope | t: days:production.days }}'),
    '{% if production.rows != empty %}' + counts('production') + '{% endif %}',
    list('candidates', label('candidates'), name),
    '{% if candidates != empty %}' + line(label('confirm')) + '{% endif %}',
    list(
      'atRisk',
      label('atRisk'),
      name +
        " — {{ 'debrief.scores' | t: total:p.pointsTotal, soFar:p.pointsSoFar, flagged:p.flaggedCount }}" +
        reached,
    ),
    '{% endif %}',
    html ? '</div>' : '',
  ].join('');
}
export const template = { subject, text: body(false), html: body(true) };
