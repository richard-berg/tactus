import { expect, test } from 'vitest';
import { pipelineReportKind } from './index.ts';

const { parameters } = pipelineReportKind;
test('pipeline defaults and parameter bounds', () => {
  const midpoint = { kind: 'midpoint' };
  const before = (days: number) => ({ kind: 'days_before_performance', days });
  expect(parameters.parse({})).toEqual({
    sendOn: [midpoint, before(14)],
    nextInSameSeason: false,
    ensembleId: null,
  });
  expect(
    parameters.safeParse({
      sendOn: [midpoint, before(1), before(14), before(120)],
    }).success,
  ).toBe(true);
  for (const sendOn of [
    [],
    [before(0)],
    [before(121)],
    [before(1.5)],
    Array.from({ length: 5 }, () => midpoint),
    [{ kind: 'midpoint', days: 1 }],
  ]) {
    expect(parameters.safeParse({ sendOn }).success).toBe(false);
  }
});

test('pipeline recipients need both organization grants and a production subject', async () => {
  const params = parameters.parse({});
  const subject = {
    type: 'production' as const,
    id: '01920000-0000-7000-8000-000000007f02',
  };
  for (const allowed of ['rosters:read', 'auditions:read']) {
    expect(
      await pipelineReportKind.canView(
        { can: (cap) => Promise.resolve(cap === allowed) },
        subject,
        params,
      ),
    ).toBe(false);
  }
  const orgOnly = {
    can: (_cap: string, target?: { kind: string }) =>
      Promise.resolve(target?.kind === 'org'),
  };
  expect(await pipelineReportKind.canView(orgOnly, subject, params)).toBe(true);
  expect(await pipelineReportKind.canView(orgOnly, null, params)).toBe(false);
  expect(
    await pipelineReportKind.canView(
      orgOnly,
      { ...subject, type: 'event' },
      params,
    ),
  ).toBe(false);
});
