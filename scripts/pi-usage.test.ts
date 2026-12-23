import { expect, test } from 'vitest';
import { runsIssue, sessionCalls, summarize } from './pi-usage.js';

const session = [
  { type: 'session', cwd: 'C:\\Code\\tactus' },
  {
    type: 'message',
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'Build GitHub issue #58 with me.' }],
    },
  },
  {
    type: 'message',
    timestamp: '2026-11-27T18:03:44.632Z',
    message: {
      role: 'assistant',
      model: 'deepseek/deepseek-v4-pro-0813',
      usage: {
        input: 1000,
        cacheRead: 9000,
        output: 200,
        cost: { total: 0.002, totalFromProvider: true },
      },
    },
  },
  {
    type: 'message',
    timestamp: '2026-11-28T09:00:00.000Z',
    message: {
      role: 'assistant',
      model: 'deepseek/deepseek-v4.1-flash-1017',
      usage: { input: 500, cacheRead: 0, output: 50, cost: { total: 0.001 } },
    },
  },
]
  .map((entry) => JSON.stringify(entry))
  .join('\n');

test('reads billed calls, tagging each with its project, issue, and day', () => {
  const calls = sessionCalls(`${session}\n{"type":"mess`);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({
    project: 'C:\\Code\\tactus',
    issue: '#58',
    day: '2026-11-27',
    cacheRead: 9000,
    estimated: false,
  });
  expect(calls[1]).toMatchObject({ day: '2026-11-28', estimated: true });
});

test('a session with no /issue prompt is tagged (none)', () => {
  const plain = sessionCalls(
    [
      '{"type":"session","cwd":"/workspaces/tactus"}',
      '{"type":"message","message":{"role":"user","content":"hi"}}',
      '{"type":"message","message":{"role":"assistant","usage":{"input":1}}}',
    ].join('\n'),
  );
  expect(plain[0]?.issue).toBe('(none)');
});

test('summarizes cost and the share of input served from cache, most expensive first', () => {
  const rows = summarize(sessionCalls(session), (c) => c.model);
  expect(rows.map((r) => r.key)).toEqual([
    'deepseek/deepseek-v4-pro-0813',
    'deepseek/deepseek-v4.1-flash-1017',
  ]);
  expect(rows[0]?.cacheHit).toBeCloseTo(0.9);
  expect(rows[1]?.cacheHit).toBe(0);
  expect(summarize(sessionCalls(session), () => 'all')[0]).toMatchObject({
    calls: 2,
    cost: 0.003,
  });
});

test('an unattended build’s session counts under its issue', () => {
  expect(runsIssue('runs/173/2026-12-20T12-32-01-1/x.jsonl')).toBe('173');
  expect(runsIssue('runs\\173\\2026-12-20T12-32-01-1\\x.jsonl')).toBe('173');
  expect(runsIssue('--workspaces-tactus--/x.jsonl')).toBeUndefined();
});
