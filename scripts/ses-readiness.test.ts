import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { checkSesEvidence, drills } from './ses-readiness.ts';

const revision = '1a'.repeat(20);
const expected = [
  'signup',
  'added_notice',
  'list_unsubscribe',
  'category_unsubscribe',
  'bounce',
  'complaint',
  'quota',
  'breaker',
  'abuse_response',
];
const check = (traces: unknown) =>
  checkSesEvidence(revision, { revision, traces });

test('the full January checklist is required for each revision', () => {
  expect(check({})).toEqual({ complete: false, missing: expected, failed: [] });
  expect(check(JSON.parse(JSON.stringify(drills)))).toEqual({
    complete: true,
    missing: [],
    failed: [],
  });
  for (const candidate of [undefined, '0'.repeat(40), '1a', 'ba'.repeat(20)]) {
    expect(() =>
      checkSesEvidence(candidate, { revision, traces: drills }),
    ).toThrow('Invalid SES drill evidence.');
  }
  expect(() =>
    checkSesEvidence('0'.repeat(40), {
      revision: '0'.repeat(40),
      traces: drills,
    }),
  ).toThrow();
});

test.each(Object.entries(drills))(
  '%s cannot omit, substitute or duplicate a step or borrow the other tenant’s result',
  (control, steps) => {
    const verify = (changed: unknown) => {
      expect(check({ ...drills, [control]: changed })).toEqual({
        complete: false,
        missing: [],
        failed: [control],
      });
    };
    for (const [index, [org, stimulus, outcome]] of steps.entries()) {
      verify(steps.toSpliced(index, 1));
      verify([...steps.slice(0, index), steps[index], ...steps.slice(index)]);
      const altered: unknown[] = [...steps];
      altered[index] = [org === 'A' ? 'B' : 'A', stimulus, outcome];
      verify(altered);
      altered[index] = [
        org,
        stimulus,
        outcome === 'blocked' ? 'accepted' : 'blocked',
      ];
      verify(altered);
    }
  },
);

test('a complaint affects the same address globally while its source stays private', () => {
  const complaint = [
    ['A', 'deliver_shared', 'accepted'],
    ['B', 'misattributed_feedback', 'ignored'],
    ['B', 'deliver_shared', 'accepted'],
    ['A', 'complaint', 'suppressed'],
    ['A', 'repeat_feedback', 'unchanged'],
    ['A', 'retry_shared', 'blocked'],
    ['B', 'deliver_shared', 'blocked'],
    ['B', 'deliver_control', 'accepted'],
    ['B', 'read_source_event', 'denied'],
  ];
  expect(check({ ...drills, complaint })).toMatchObject({ complete: true });
  expect(check({ ...drills, bounce: complaint })).toMatchObject({
    failed: ['bounce'],
  });
  expect(check({ ...drills, complaint: complaint.toReversed() })).toMatchObject(
    { failed: ['complaint'] },
  );
});

const marker = 'synthetic-secret@example.test';
test.each([
  marker,
  JSON.stringify({ revision, traces: { [marker]: [] } }),
  JSON.stringify({
    revision,
    traces: { ...drills, abuse_response: [{ address: marker }] },
  }),
  JSON.stringify({ revision, traces: drills, raw: marker }),
])(
  'CLI redacts invalid JSON, raw feedback and unexpected fields, case %#',
  (input) => {
    const cli = fileURLToPath(new URL('./ses-readiness.ts', import.meta.url));
    const result = spawnSync(process.execPath, [cli, revision], {
      input,
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(marker);
    expect(result.stdout + result.stderr).toMatch(
      /Invalid SES drill evidence|"failed":\["abuse_response"\]/,
    );
  },
);

test('the addition source can be required when verifying separate evidence reports', () => {
  const revision = 'b'.repeat(40);
  const input = { revision, additionSource: 'admin', traces: drills };
  expect(checkSesEvidence(revision, input, 'admin').complete).toBe(true);
  for (const [report, expected] of [
    [input, 'import'],
    [{ revision, traces: drills }, 'admin'],
    [{ ...input, additionSource: 'synthetic-private-source' }, undefined],
  ]) {
    expect(() => checkSesEvidence(revision, report, expected)).toThrow(
      'Invalid SES drill evidence.',
    );
  }
});
