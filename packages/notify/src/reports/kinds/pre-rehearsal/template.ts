import { schema } from '@tactus/db';
import { PreRehearsalStatus, type PreRehearsalDashboard } from '@tactus/domain';
import { defineCatalog, field } from '../../../templates/catalogs/index.ts';

const {
  event,
  section,
  orgPerson,
  rsvp,
  attendance,
  attendanceValueDef,
  rosterStateDef,
  rosterEventOverride,
} = schema;
const sources = [
  rosterStateDef.category,
  rosterEventOverride.category,
  rsvp.value,
  attendance.attendanceValueDefId,
  attendanceValueDef.category,
];
const columns = PreRehearsalStatus.options;
const countFields = (prefix: string) =>
  columns.map((key) => field(prefix + key, key, sources, 'number'));
export const catalog = defineCatalog('report:pre_rehearsal', 1, [
  field('event.title', 'Event name', [event.title]),
  field('event.startsAt', 'Event start', [event.startsAt], 'instant'),
  field('event.timeZone', 'Event time zone', [event.timeZone]),
  field('app.url', 'Organization home page'),
  {
    ...field(
      'rows',
      'Section counts',
      [section.sortOrder, section.parentSectionId],
      'list',
    ),
    item: [
      field('name', 'Section name', [section.name]),
      field('color', 'Section color', [section.color]),
      ...countFields('counts.'),
    ],
  },
  ...countFields('totals.'),
  {
    ...field('groups', 'Non-empty response lists', sources, 'list'),
    item: [
      field('heading', 'Translation key'),
      {
        ...field('people', 'People in section order', sources, 'list'),
        item: [
          field('orgPersonId', 'Member page ID', [orgPerson.id]),
          field('name', 'Display name', [
            orgPerson.givenName,
            orgPerson.familyName,
            orgPerson.preferredName,
          ]),
          field('section', 'Section name', [section.name]),
        ],
      },
    ],
  },
]);

export function templateData(dashboard: PreRehearsalDashboard, appUrl: string) {
  const { event, sections, rows, totals, lists } = dashboard;
  const byId = new Map(sections.map((s) => [s.sectionId, s]));
  return {
    event,
    app: { url: appUrl },
    totals,
    rows: rows.map(({ sectionId, counts }) => {
      const section = byId.get(sectionId);
      return { name: section?.name, color: section?.color ?? '', counts };
    }),
    groups: Object.entries(lists)
      .filter(([, people]) => people.length)
      .map(([key, people]) => ({
        heading: key === 'notMarked' ? 'pre.not_marked' : 'pre.' + key,
        people: people.map(({ orgPersonId, displayName, sectionId }) => ({
          orgPersonId,
          name: displayName,
          section: byId.get(sectionId)?.name,
        })),
      })),
  };
}

const subject =
  "{% assign when = event.startsAt | date_local:'date', event.timeZone %}{{ 'pre.subject' | t: title:event.title, date:when }}";
const label = (key: string) => "{{ 'pre." + key + "' | t }}";
const textCounts = (prefix: string) =>
  columns.map((key) => '{{ ' + prefix + key + ' }}').join(' | ');
const text = `${subject}

${['section', ...columns].map(label).join(' | ')}
{% for row in rows %}{{ row.name }} | ${textCounts('row.counts.')}
{% endfor %}${label('total')} | ${textCounts('totals.')}
{% for group in groups %}
{{ group.heading | t }}
{% for person in group.people %}- {{ person.name }} ({{ person.section }})
{% endfor %}{% endfor %}`;

const cell = 'style="border-bottom:1px solid #ddd;padding:6px;text-align:left"';
const cells = (prefix: string) =>
  columns.map((key) => `<td ${cell}>{{ ${prefix}${key} }}</td>`).join('');
const html = `<div style="max-width:600px;margin:auto;font-family:sans-serif">
<h1 style="font-size:22px">${subject}</h1>
<table style="width:100%;border-collapse:collapse;font-size:14px">
<thead><tr>${['section', ...columns].map((key) => `<th scope="col" ${cell}>${label(key)}</th>`).join('')}</tr></thead>
<tbody>{% for row in rows %}<tr><th scope="row" ${cell}>{% if row.color != '' %}<span style="display:inline-block;width:10px;height:10px;background-color:{{ row.color }}"></span> {% endif %}{{ row.name }}</th>${cells('row.counts.')}</tr>{% endfor %}</tbody>
<tfoot><tr><th scope="row" ${cell}>${label('total')}</th>${cells('totals.')}</tr></tfoot>
</table>
{% for group in groups %}<h2 style="font-size:18px">{{ group.heading | t }}</h2>
<ul>{% for person in group.people %}<li><a href="{{ app.url }}/people/{{ person.orgPersonId }}">{{ person.name }}</a> ({{ person.section }})</li>{% endfor %}</ul>{% endfor %}
</div>`;

export const template = { subject, text, html };
