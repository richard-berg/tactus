import { schema } from '@tactus/db';
import { defineCatalog, field } from '../../../templates/catalogs/index.ts';

const { production, event, pipelineSection, personGroup, orgPerson } = schema;
const productions = ['current', 'next'];
export const catalog = defineCatalog('report:pipeline', 1, [
  field('app.url', 'Organization home page'),
  field('asOf', 'Report instant', [], 'instant'),
  ...productions.flatMap((key) => [
    field(key + '.name', 'Production name', [production.name]),
    field(
      key + '.firstEventStartsAt',
      'First event',
      [event.startsAt],
      'instant',
    ),
    field(
      key + '.performanceStartsAt',
      'Performance',
      [event.startsAt],
      'instant',
    ),
  ]),
  {
    ...field(
      'sections',
      'Ordered audiences',
      [pipelineSection.sortOrder],
      'list',
    ),
    item: [
      field('name', 'Group name', [personGroup.name]),
      field('emphasis', 'Action or info', [pipelineSection.emphasis]),
      {
        ...field('members', 'Group members', [personGroup.id], 'list'),
        item: [
          field('orgPersonId', 'Member page ID', [orgPerson.id]),
          field('displayName', 'Display name', [
            orgPerson.preferredName,
            orgPerson.givenName,
            orgPerson.familyName,
          ]),
        ],
      },
    ],
  },
]);

const subject =
  "{% assign when = asOf | date_local:'date' %}{{ 'pipeline.subject' | t: next:next.name, date:when }}";
const label = (key: string) => "{{ 'pipeline." + key + "' | t }}";
const dates = productions.map(
  (key) =>
    `${label(key)}: {{ ${key}.name }} · ${label('first')}: {{ ${key}.firstEventStartsAt | date_local:'date' }} · ${label('performance')}: {{ ${key}.performanceStartsAt | date_local:'date' }}`,
);
const action = "{% if section.emphasis == 'action' %}";
const text = `${subject}
${dates.join('\n')}
{% for section in sections %}{% if section.members != empty %}
${action}${label('action')}: {% endif %}{{ section.name }}
{% for member in section.members %}- {{ member.displayName }}
{% endfor %}{% endif %}{% endfor %}`;
const html = `<div style="max-width:600px;margin:auto;font-family:sans-serif">
<h1 style="font-size:22px">${subject}</h1>
${dates.map((line) => '<p>' + line + '</p>').join('\n')}
{% for section in sections %}{% if section.members != empty %}
<h2 style="font-size:18px;${action}border-left:4px solid #9a3412;padding-left:8px;color:#9a3412{% endif %}">${action}${label('action')}: {% endif %}{{ section.name }}</h2>
<ul>{% for member in section.members %}<li><a href="{{ app.url }}/people/{{ member.orgPersonId }}">{{ member.displayName }}</a></li>{% endfor %}</ul>
{% endif %}{% endfor %}</div>`;

export const template = { subject, text, html };
