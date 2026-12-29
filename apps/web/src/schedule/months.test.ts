import { expect, test } from 'vitest';
import { eventMonths } from './months.ts';

test('events stay chronological when March recurs after April in another zone', () => {
  const first = {
    id: '01920000-0000-7000-8000-000000001461',
    startsAt: '2027-03-31T23:30:00Z',
    timeZone: 'America/New_York',
  };
  const london = {
    id: '01920000-0000-7000-8000-000000001462',
    startsAt: '2027-04-01T00:30:00Z',
    timeZone: 'Europe/London',
  };
  const third = {
    id: '01920000-0000-7000-8000-000000001463',
    startsAt: '2027-04-01T02:00:00Z',
    timeZone: 'America/New_York',
  };
  const fourth = {
    id: '01920000-0000-7000-8000-000000001464',
    startsAt: '2027-04-01T03:00:00Z',
    timeZone: 'America/New_York',
  };
  expect(eventMonths([first, london, third, fourth], 'en')).toEqual([
    { firstId: first.id, month: 'March 2027', items: [first] },
    { firstId: london.id, month: 'April 2027', items: [london] },
    { firstId: third.id, month: 'March 2027', items: [third, fourth] },
  ]);
});
