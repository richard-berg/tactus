import { z } from '@hono/zod-openapi';
import { dataClassOf, schema } from '@tactus/db';
import { expect, test } from 'vitest';
import { field, fieldSources } from './fields.ts';
import { AttendanceReportEventsPage } from './routes/attendance-events.ts';
import { AttendancePolicyEnsemblesPage } from './routes/attendance-policy.ts';
import { AttendancePolicyVersionsPage } from './routes/attendance-policy-versions.ts';
import { RosterView, AttendanceGrid } from './routes/rosters.ts';
import { PeoplePage, PersonDetail } from './routes/people.ts';
import {
  SeasonsPage,
  ProductionsPage,
  ProductionDetail,
  EventsPage,
  EventDetail,
} from './routes/schedule.ts';

function unsafeFields(
  type: z.core.$ZodType,
  path = '',
  allowPersonal = type === PersonDetail,
): string[] {
  const sources = fieldSources.get(type);
  if (sources) {
    const expected =
      allowPersonal && path.startsWith('.personal.') ? 'personal' : 'directory';
    return sources.length &&
      sources.every((column) => dataClassOf(column) === expected)
      ? []
      : [path];
  }
  if (type instanceof z.ZodObject) {
    const fields: Record<string, z.ZodType> = type.shape;
    return Object.entries(fields).flatMap(([key, value]) =>
      unsafeFields(value, path + '.' + key, allowPersonal),
    );
  }
  if (type instanceof z.ZodArray)
    return unsafeFields(type.element, path, allowPersonal);
  if (type instanceof z.ZodNullable || type instanceof z.ZodOptional)
    return unsafeFields(type.unwrap(), path, allowPersonal);
  return ['.asOf', '.nextCursor'].includes(path) ? [] : [path];
}

test('every people response field declares directory sources or gated personal sources', () => {
  expect(unsafeFields(PeoplePage)).toEqual([]);
  expect(unsafeFields(PersonDetail)).toEqual([]);
  expect(
    unsafeFields(
      z.object({
        unmapped: z.string(),
        leaked: field(z.string(), schema.orgPerson.email),
        personal: z.object({
          notes: field(z.string(), schema.audition.auditionNotes),
        }),
      }),
      '',
      true,
    ),
  ).toEqual(['.unmapped', '.leaked', '.personal.notes']);
});

test('schedule and attendance picker responses contain only directory fields', () => {
  for (const type of [
    AttendanceReportEventsPage,
    AttendancePolicyEnsemblesPage,
    AttendancePolicyVersionsPage,
    RosterView,
    AttendanceGrid,
    SeasonsPage,
    ProductionsPage,
    ProductionDetail,
    EventsPage,
    EventDetail,
  ])
    expect(unsafeFields(type)).toEqual([]);
});
