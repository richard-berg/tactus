import { describe, expect, test } from 'vitest';
import {
  CreateRosterStateDefInput,
  OVERRIDE_CATEGORIES,
  ROSTER_CATEGORIES,
  SetRosterEventOverrideInput,
  SetRosterStateInput,
  UpdateRosterStateDefInput,
} from './rosters.ts';

const ID = '01920000-0000-7000-8000-000000001001';

describe('the roster value lists', () => {
  test('an override category is a roster category, but never candidate', () => {
    expect(ROSTER_CATEGORIES).toEqual(['candidate', 'on_roster', 'off_roster']);
    expect(OVERRIDE_CATEGORIES).toEqual(['on_roster', 'off_roster']);
    for (const category of OVERRIDE_CATEGORIES) {
      expect(ROSTER_CATEGORIES).toContain(category);
    }
  });
});

describe('the roster inputs', () => {
  test('a state needs a name, a color (normalized), and a category; sortOrder is optional', () => {
    expect(
      CreateRosterStateDefInput.parse({
        name: '  Partial ',
        color: '#FDD835',
        category: 'on_roster',
      }),
    ).toEqual({ name: 'Partial', color: '#fdd835', category: 'on_roster' });
    for (const bad of [
      { name: '', color: '#fdd835', category: 'on_roster' },
      { name: 'X', color: 'yellow', category: 'on_roster' },
      { name: 'X', color: '#fdd835', category: 'maybe' },
    ]) {
      expect(CreateRosterStateDefInput.safeParse(bad).success).toBe(false);
    }
  });

  test('an update needs at least one field', () => {
    expect(
      UpdateRosterStateDefInput.safeParse({ rosterStateDefId: ID }).success,
    ).toBe(false);
    expect(
      UpdateRosterStateDefInput.safeParse({
        rosterStateDefId: ID,
        sortOrder: 2,
      }).success,
    ).toBe(true);
  });

  test('set_state takes a state or null and an optional instant', () => {
    const base = { orgPersonId: ID, productionId: ID };
    expect(
      SetRosterStateInput.safeParse({ ...base, rosterStateDefId: null })
        .success,
    ).toBe(true);
    expect(
      SetRosterStateInput.safeParse({
        ...base,
        rosterStateDefId: ID,
        at: '2026-11-12T00:00:00Z',
      }).success,
    ).toBe(true);
    expect(
      SetRosterStateInput.safeParse({
        ...base,
        rosterStateDefId: ID,
        at: 'soon',
      }).success,
    ).toBe(false);
    expect(SetRosterStateInput.safeParse(base).success).toBe(false);
  });

  test('an event override is on, off, or null; never candidate', () => {
    const base = { orgPersonId: ID, eventId: ID };
    for (const category of ['on_roster', 'off_roster', null]) {
      expect(
        SetRosterEventOverrideInput.safeParse({ ...base, category }).success,
      ).toBe(true);
    }
    expect(
      SetRosterEventOverrideInput.safeParse({ ...base, category: 'candidate' })
        .success,
    ).toBe(false);
  });

  test('error messages never quote the input', () => {
    const result = CreateRosterStateDefInput.safeParse({
      name: 'x'.repeat(61),
      color: 'secret-color-value',
      category: 'secret-category',
    });
    expect(result.success).toBe(false);
    const text = JSON.stringify(result.error?.issues);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('x'.repeat(61));
  });
});
