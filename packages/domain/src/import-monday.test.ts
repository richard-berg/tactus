import { expect, test } from 'vitest';
import {
  MondayConfig,
  MondayCredentials,
  MondayRecords,
} from './import-monday.ts';

test('Monday defaults, title overrides and credentials are independent strict contracts', () => {
  const config = { workspaceId: '123' };
  expect(MondayConfig.parse(config)).toEqual({
    ...config,
    rosterBoardPattern: '^Roster (\\d{4})-(\\d{2})$',
    auditionsBoardPattern: '^Auditions$',
    columns: {},
  });
  for (const input of [
    { ...config, token: 'synthetic' },
    { workspaceId: 'x' },
    { workspaceId: '0'.repeat(21) },
    { ...config, columns: { website: ' ' } },
    { ...config, columns: { unknown: 'column' } },
  ])
    expect(MondayConfig.safeParse(input).success).toBe(false);
  expect(MondayCredentials.parse({ token: 'synthetic' })).toEqual({
    token: 'synthetic',
  });
  for (const token of ['', 'synthetic token', 't'.repeat(4097)]) {
    expect(MondayCredentials.safeParse({ token }).success).toBe(false);
  }
  expect(
    MondayCredentials.safeParse({ token: 'synthetic', ...config }).success,
  ).toBe(false);
});

test.each(['rosterBoardPattern', 'auditionsBoardPattern'])(
  '%s admits simple captures and rejects unsafe expressions',
  (key) => {
    const accepts = (pattern: string) =>
      MondayConfig.safeParse({ workspaceId: '1', [key]: pattern }).success;
    for (const pattern of [
      '^Songs ([0-9]{4})/(\\d{2})$',
      '^Voices (.+)$',
      '^A[+?]\\(B\\)$',
      'a'.repeat(200),
    ]) {
      expect(accepts(pattern)).toBe(true);
    }
    for (const pattern of [
      'a'.repeat(201),
      '(',
      '(.*)+',
      '(?:a{2}){2}',
      '((a+))?',
      '(a|aa)+$',
      '(?=a)',
      '(x)\\1',
      'a*a*a*',
    ]) {
      expect(accepts(pattern)).toBe(false);
    }
  },
);

test('Monday records reject undeclared fields and invalid local dates and times', () => {
  const item = {
    boardId: '1',
    itemId: '2',
    name: 'Synthetic',
    groupId: 'g',
    groupTitle: 'Applicants',
  };
  const schema = MondayRecords['monday.audition_item'];
  expect(schema.safeParse(item).success).toBe(true);
  for (const extra of [
    { notes: 'text' },
    { auditionDate: '2025-02-29' },
    { auditionTime: '29:00' },
    { voicePart: { index: 1, label: 'T', extra: true } },
  ]) {
    expect(schema.safeParse({ ...item, ...extra }).success).toBe(false);
  }
});
