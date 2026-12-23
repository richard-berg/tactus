import { expect, test } from 'vitest';
import { projectDir, report, sessionUsage } from './claude-usage.ts';

const usage = (output: number) => ({
  input_tokens: 2,
  cache_creation_input_tokens: 100,
  cache_read_input_tokens: 1000,
  output_tokens: output,
});

const transcript = [
  {
    type: 'user',
    timestamp: '2026-11-28T01:10:00.000Z',
    message: {
      content:
        '<command-name>/clear</command-name><command-args></command-args>',
    },
  },
  { type: 'user', isMeta: true, message: { content: 'Caveat: see #999' } },
  {
    type: 'user',
    message: {
      content:
        'use harden-spec to prepare #133 and #134 <system-reminder>about #777</system-reminder>',
    },
  },
  // One API response is written as one line per content block, each carrying the same usage.
  {
    type: 'assistant',
    message: {
      id: 'm1',
      model: 'claude-opus-5-5',
      usage: usage(50),
      content: [],
    },
  },
  {
    type: 'assistant',
    message: {
      id: 'm1',
      model: 'claude-opus-5-5',
      usage: usage(50),
      content: [
        {
          type: 'tool_use',
          name: 'Skill',
          input: { skill: 'harden-spec', args: '39 17' },
        },
      ],
    },
  },
  {
    type: 'user',
    message: { content: [{ type: 'tool_result', content: 'see #555' }] },
  },
  {
    type: 'assistant',
    message: {
      id: 'm3',
      model: '<synthetic>',
      usage: usage(0),
      content: [
        {
          type: 'tool_use',
          name: 'Bash',
          input: {
            command:
              'gh issue view 7; gh issue edit 41 --add-label agent-brief',
          },
        },
      ],
    },
  },
  {
    type: 'assistant',
    message: {
      id: 'm2',
      model: 'claude-haiku-5-5',
      usage: usage(5),
      content: [],
    },
  },
  { type: 'cost-state', totalCostUSD: 1.5 },
  { type: 'cost-state', totalCostUSD: 3.25 },
]
  .map((entry) => JSON.stringify(entry))
  .join('\n');

test("reads a session's cost, skills, issues, and tokens, counting each message once", () => {
  expect(
    sessionUsage('a289034a-b996', `${transcript}\n{"type":"assis`),
  ).toEqual({
    id: 'a289034a-b996',
    day: '2026-11-28',
    prompt: 'use harden-spec to prepare #133 and #134',
    skills: ['harden-spec'],
    issues: [17, 39, 41, 133, 134],
    costUSD: 3.25,
    tokens: {
      'claude-opus-5-5': {
        input: 2,
        cacheWrite: 100,
        cacheRead: 1000,
        output: 50,
      },
      'claude-haiku-5-5': {
        input: 2,
        cacheWrite: 100,
        cacheRead: 1000,
        output: 5,
      },
    },
  });
});

test('a typed slash command counts as a skill, with its arguments as issues', () => {
  const typed = JSON.stringify({
    type: 'user',
    message: {
      content:
        '<command-name>/review-builds</command-name><command-args>01a2 #23</command-args>',
    },
  });
  const s = sessionUsage('x', typed);
  expect(s.skills).toEqual(['review-builds']);
  expect(s.issues).toEqual([23]);
  expect(s.costUSD).toBeUndefined();
});

test('finds the transcript folder the way Claude Code names it', () => {
  expect(
    projectDir(String.raw`C:\Code\tactus`, String.raw`C:\Users\op`).replaceAll(
      '\\',
      '/',
    ),
  ).toBe('C:/Users/op/.claude/projects/C--Code-tactus');
});

test('reports sessions oldest first, with a total that says how many have no cost yet', () => {
  const a = sessionUsage('bbbbbbbb', transcript);
  const b = {
    ...sessionUsage('aaaaaaaa', transcript),
    day: '2026-11-29',
    costUSD: undefined,
  };
  const lines = report([b, a]).split('\n');
  expect(lines[0]).toBe(
    '2026-11-28  bbbbbbbb  $  3.25  #17 #39 #41 #133 #134 [harden-spec]',
  );
  expect(lines.at(-1)).toBe(
    'total $3.25 over 2 sessions (1 without a cost yet)',
  );
});
