import { schema } from '@tactus/db';
import type { TemplateKind } from '@tactus/domain';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  defineCatalog,
  type MergeField,
  type MergeFieldCatalog,
} from './define.ts';
export {
  defineCatalog,
  projectMergeData,
  type MergeField,
  type MergeFieldCatalog,
} from './define.ts';

export function field(
  path: string,
  description: string,
  columns: AnyPgColumn[] = [],
  type: MergeField['type'] = 'string',
): MergeField {
  return {
    path,
    description,
    type,
    dataClass: 'directory',
    sources: columns.map((column) => ({
      table: column.table,
      column: column.name,
    })),
  };
}

const { org, orgPerson, event, production, season, rsvp } = schema;
const common = [
  field('org.name', 'Organization name', [org.name]),
  field('recipient.display_name', 'Recipient display name', [
    orgPerson.preferredName,
    orgPerson.givenName,
    orgPerson.familyName,
  ]),
  field('recipient.first_name', 'Preferred or given name', [
    orgPerson.preferredName,
    orgPerson.givenName,
  ]),
  field('app.url', 'Organization home page'),
  field('now', 'Current instant', [], 'instant'),
];

function eventSummary(prefix = '') {
  return [
    field(prefix + 'title', 'Event title', [event.title]),
    field(
      prefix + 'starts_at',
      'Event start instant',
      [event.startsAt],
      'instant',
    ),
    field(prefix + 'time_zone', 'Event time zone', [event.timeZone]),
  ];
}

function productionFields(root: string): MergeField[] {
  return [
    field(root + '.name', 'Production name', [production.name]),
    field(root + '.season.name', 'Season name', [season.name]),
    field(root + '.url', 'Production page'),
    ...eventSummary(root + '.first_event.'),
    ...eventSummary(root + '.performance.'),
    {
      ...field(
        root + '.events',
        'Non-cancelled events in order',
        [
          event.status,
          event.startsAt,
          event.id,
          schema.attendance.source,
          schema.attendance.recordedAt,
        ],
        'list',
      ),
      item: [...eventSummary(), field('url', 'Event page')],
    },
  ];
}

export const CATALOGS: Readonly<Record<TemplateKind, MergeFieldCatalog>> =
  Object.freeze({
    event_relative: defineCatalog('event_relative', 1, [
      ...common,
      ...eventSummary('event.'),
      field('event.ends_at', 'Event end instant', [event.endsAt], 'instant'),
      field('event.call_at', 'Call instant, if set', [event.callAt], 'instant'),
      field('event.location', 'Event location', [event.location]),
      field('event.status', 'Event status', [event.status]),
      field('event.url', 'Event page'),
      field('event.production.name', 'Production name, if any', [
        production.name,
      ]),
      field('recipient.rsvp', 'Visible RSVP or an empty string', [rsvp.value]),
    ]),
    production_start_relative: defineCatalog('production_start_relative', 1, [
      ...common,
      ...productionFields('production'),
    ]),
    recurring: defineCatalog('recurring', 1, [
      ...common,
      ...productionFields('context_production'),
      {
        ...field(
          'recipient.unanswered_events',
          'Upcoming events where this recipient is expected and has no visible RSVP or attendance mark. Excludes calendar-only events.',
          [
            event.status,
            event.startsAt,
            event.id,
            event.eventTypeId,
            event.invitationModeOverride,
            production.invitationModeOverride,
            schema.eventType.defaultInvitationMode,
            rsvp.recordedAt,
            rsvp.source,
            schema.attendance.recordedAt,
            schema.rosterEventOverride.category,
            schema.rosterStateDef.category,
          ],
          'list',
        ),
        skipRecipientIfEmpty: true,
        item: [...eventSummary(), field('url', 'Event page')],
      },
    ]),
  });
