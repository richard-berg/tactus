// Keeps the agent harness consistent with itself (ADR-020): what AGENTS.md tells a builder
// is protected must be exactly what the Pi guard protects, and every skill AGENTS.md names must exist.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { OPERATOR_PATHS } from '../.pi/extensions/guard/rules.ts';

const agents = readFileSync('AGENTS.md', 'utf8');

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start < 0) return '';
  const end = markdown.indexOf('\n## ', start + 1);
  return markdown.slice(start, end < 0 ? undefined : end);
}

test('AGENTS.md lists exactly the paths the guard protects', () => {
  const listed = section(agents, 'Protected paths')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('- '))
    .flatMap((line) => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? ''))
    // Landed migrations are refused by a rule of their own.
    .filter((p) => p !== 'packages/db/migrations/');
  expect([...listed].sort()).toEqual([...OPERATOR_PATHS].sort());
});

test('every skill AGENTS.md names exists', () => {
  const skills = [
    ...section(agents, 'Skills (read the ones your task needs)').matchAll(
      /^- `([\w-]+)`/gm,
    ),
  ].map((m) => m[1] ?? '');
  expect(skills.length).toBeGreaterThan(0);
  for (const skill of skills)
    expect(existsSync(`.agents/skills/${skill}/SKILL.md`), skill).toBe(true);
});

test('AGENTS.md carries no dates, so the cached prompt prefix stays the same across sessions', () => {
  expect(agents.match(/\b20\d\d-\d\d-\d\d\b/g) ?? []).toEqual([]);
});

test("every root pnpm script is in README.md's command list", () => {
  const readme = section(readFileSync('README.md', 'utf8'), 'Development');
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
    scripts: Record<string, string>;
  };
  const missing = Object.keys(scripts).filter(
    (s) =>
      !readme.includes(`\`pnpm ${s}\``) && !readme.includes(`\`pnpm ${s} `),
  );
  expect(missing).toEqual([]);
});

test('the devcontainer guide documents every option of the agent commands', () => {
  const guide = readFileSync('.devcontainer/README.md', 'utf8');
  for (const file of [
    'drive.sh',
    'pi-runs.ts',
    'agent-merge.ts',
    'deep-review.ts',
    'pi-usage.ts',
    'claude-usage.ts',
  ]) {
    // Each script's opening comment is its own usage text.
    const header =
      /^(?:(?:#|\/\/).*\r?\n)+/.exec(
        readFileSync(join('scripts', file), 'utf8'),
      )?.[0] ?? '';
    const options = [
      ...header.matchAll(/(?<=[\s[(`|])--[a-z][a-z-]+|\bDRIVE_[A-Z_]+/g),
    ].map((m) => m[0]);
    expect(options.length, file).toBeGreaterThan(0);
    for (const option of options)
      expect(guide, `${file} ${option}`).toContain(option);
  }
});

// flock is Linux's, and so is the driver: it runs in the devcontainer.
if (process.platform === 'linux') {
  test('simultaneous issue sessions never switch or edit the launcher checkout', () => {
    const root = mkdtempSync(join(tmpdir(), 'isolated-'));
    const script = resolve('scripts/agent-worktree.sh');
    try {
      const result = spawnSync(
        'bash',
        [
          '-ec',
          `
git init -q -b main
echo original > file
git add file
git -c user.name=Test -c user.email=test@example.invalid commit -qm baseline
git remote add origin "$PWD"
echo operator > file
bash "$1" pi/42 > first &
first=$!
bash "$1" pi/42 > second &
second=$!
wait "$first"
wait "$second"
a=$(cat first)
b=$(cat second)
test "$a" != "$b"
test "$(git -C "$a" branch --show-current)" != "$(git -C "$b" branch --show-current)"
echo changed > "$a/file"
test "$(cat "$b/file")" = original
test "$(cat file)" = operator
test "$(git branch --show-current)" = main
`,
          'test',
          script,
        ],
        { cwd: root, env: { ...process.env, HOME: root }, encoding: 'utf8' },
      );
      expect(result.status, result.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const gitStub = 'if [ "$1" = rev-parse ]; then echo "$HOME"; fi';
  const drive = resolve('scripts/drive.sh');
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync('bash', [drive, ...args], {
      cwd: tmpdir(),
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: 20_000,
    });

  test('drive.sh refuses a bad command line', () => {
    for (const args of [
      ['--parallel'],
      ['--parallel', '0'],
      ['--parallel=two'],
      ['--agent', 'x'],
      ['--other'],
      ['--driver', 'x'],
      ['--driver', 'pi', '--agent', 'claude'],
    ])
      expect(run(args).status, args.join(' ')).toBe(2);
  });

  test("drive.sh passes its choices to the session, and a second driver can't start", () => {
    const dir = mkdtempSync(join(tmpdir(), 'drive-'));
    try {
      // Every program the loop runs is a stub. The session's asks for a stop, then tries to start a second driver,
      // which must neither run nor cancel that stop.
      for (const name of ['git', 'pnpm', 'node', 'gh'])
        writeFileSync(join(dir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const session = `#!/bin/bash
echo "$PWD" >> "${dir}/directories"
echo "$2" >> "${dir}/sessions"
touch "${dir}/.tactus/drive/STOP"
bash "${drive}" 2> "${dir}/second"
echo "$?" >> "${dir}/second"
echo "DRIVE: CONTINUE"
`;
      writeFileSync(join(dir, 'claude'), session, { mode: 0o755 });
      const env = { PATH: `${dir}:${process.env['PATH'] ?? ''}`, HOME: dir };

      // An empty Git root must stop before a driver can run in the caller's directory.
      expect(run([], env).status).toBe(1);
      expect(existsSync(join(dir, 'sessions'))).toBe(false);
      writeFileSync(join(dir, 'git'), `#!/bin/sh\n${gitStub}\n`);

      expect(run(['--agent', 'claude', '--parallel', '3'], env).status).toBe(0);
      expect(readFileSync(join(dir, 'sessions'), 'utf8')).toBe(
        '/drive claude 3\n',
      );
      expect(readFileSync(join(dir, 'second'), 'utf8')).toMatch(
        /already running.*\n1\n$/,
      );

      expect(readFileSync(join(dir, 'directories'), 'utf8')).toContain(
        '/iteration.',
      );
      // The lock went with the first driver.
      expect(run([], { ...env, DRIVE_PARALLEL: '4' }).status).toBe(0);
      expect(readFileSync(join(dir, 'sessions'), 'utf8')).toBe(
        '/drive claude 3\n/drive pi 4\n',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** Runs a Claude driver whose first session hits a usage limit, on a clock that only `sleep` moves. */
  function limitedDriver(
    opts: {
      args?: string[];
      mainRed?: boolean;
      next?: number[];
      stopAfter?: number;
    } = {},
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'drive-limit-'));
    const stub = (name: string, body: string) => {
      writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    };
    try {
      const stop = `touch "$HOME/.tactus/drive/STOP"`;
      writeFileSync(join(dir, 'clock'), '1000000\n');
      writeFileSync(
        join(dir, 'next'),
        (opts.next ?? []).map((n) => `${String(n)}\n`).join(''),
      );
      stub('git', gitStub);
      stub('gh', 'exit 0');
      stub(
        'date',
        `case "$*" in "-u +%s") cat "$HOME/clock" ;; *) exec /usr/bin/date "$@" ;; esac`,
      );
      stub(
        'sleep',
        `echo "sleep $1" >> "$HOME/calls"; echo $(($(cat "$HOME/clock") + $1)) > "$HOME/clock"
[ "$(grep -c '^sleep' "$HOME/calls")" -lt ${String(opts.stopAfter ?? 1000)} ] || ${stop}`,
      );
      stub('setsid', 'shift; echo "build $*" >> "$HOME/calls"');
      stub('pnpm', 'exit 0');
      stub(
        'node',
        `case "$*" in
  *drive-wait.ts\\ main) exit ${opts.mainRed === true ? '1' : '0'} ;;
  *drive-wait.ts\\ next*) echo "next \${*: -1}" >> "$HOME/calls"; head -1 "$HOME/next"; sed -i 1d "$HOME/next" ;;
  *agent-merge.ts\\ --drive-prs) echo merge >> "$HOME/calls"; echo "HOLD  PR #8: CI is red"; echo "MERGE  PR #9 (pi/9) x: green" ;;
esac`,
      );
      stub(
        'claude',
        `echo session >> "$HOME/calls"
if [ "$(grep -c '^session' "$HOME/calls")" = 1 ]; then echo "You've hit your session limit"; else ${stop}; echo "DRIVE: CONTINUE"; fi`,
      );
      const done = run(opts.args ?? [], {
        PATH: `${dir}:${process.env['PATH'] ?? ''}`,
        HOME: dir,
      });
      const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
      return { code: done.status, out: done.stdout, calls };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const slept = (calls: readonly string[]) =>
    calls.reduce(
      (sum, c) => sum + Number(/^sleep (\d+)$/.exec(c)?.[1] ?? 0),
      0,
    );

  test('while a usage limit lasts, a Claude driver merges and starts builds, then goes on when it ends', () => {
    const r = limitedDriver({ args: ['--parallel', '3'], next: [41, 42] });
    expect(r.code).toBe(0);
    // Builds start a minute apart, and then it looks every 5 minutes.
    const start = [
      'session',
      'merge',
      'next 3',
      'sleep 60',
      'merge',
      'next 3',
      'sleep 60',
      'merge',
      'next 3',
      'sleep 300',
    ];
    expect(
      r.calls.filter((c) => !c.startsWith('build ')).slice(0, start.length),
    ).toEqual(start);
    expect(r.calls.filter((c) => c.startsWith('build ')).sort()).toEqual([
      'build pnpm pi:runs 41',
      'build pnpm pi:runs 42',
    ]);
    // An hour, since the message gave no time, and not a second more.
    expect(slept(r.calls)).toBe(3600);
    expect(r.calls.at(-1)).toBe('session');
    expect(r.out).toContain('MERGE  PR #9');
    expect(r.out).not.toContain('HOLD');
    expect(r.out).toContain('building #41');
  });

  test("with a red main it merges and builds nothing, and with Claude's builders it starts no Pi build", () => {
    const red = limitedDriver({ mainRed: true, next: [41] });
    expect(red.calls.filter((c) => !c.startsWith('sleep'))).toEqual([
      'session',
      'session',
    ]);
    expect(slept(red.calls)).toBe(3600);
    const claude = limitedDriver({ args: ['--agent', 'claude'], next: [41] });
    expect(claude.calls).toContain('merge');
    expect(claude.calls.filter((c) => /^(next|build)/.test(c))).toEqual([]);
  });

  test('STOP ends the wait', () => {
    const r = limitedDriver({ stopAfter: 2 });
    expect(r.code).toBe(0);
    expect(slept(r.calls)).toBe(600);
    expect(r.calls.filter((c) => c === 'session')).toHaveLength(1);
  });

  /** What a Claude driver starts, with `waiting` merged PRs in the deep-review queue, until its third session. */
  function deepReviews(waiting: number, said: string) {
    const dir = mkdtempSync(join(tmpdir(), 'drive-deep-'));
    const stub = (name: string, body: string) => {
      writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`, {
        mode: 0o755,
      });
    };
    try {
      writeFileSync(join(dir, 'waiting'), String(waiting));
      stub('git', gitStub);
      for (const name of ['gh', 'pnpm', 'sleep']) stub(name, 'exit 0');
      stub('pgrep', 'echo 0; exit 1');
      stub(
        'node',
        `case "$*" in *deep-review.ts\\ --due*) [ "$(cat "$HOME/waiting")" -lt "\${@: -1}" ] || echo "#12" ;; esac`,
      );
      stub(
        'claude',
        `echo "$TACTUS_DRIVER $2" >> "$HOME/sessions"
case "$2" in /review-builds*) echo 0 > "$HOME/waiting" ;; esac
[ "$(wc -l < "$HOME/sessions")" -lt 3 ] || touch "$HOME/.tactus/drive/STOP"
echo "${said}"`,
      );
      const done = run([], {
        PATH: `${dir}:${process.env['PATH'] ?? ''}`,
        HOME: dir,
      });
      expect(done.status).toBe(0);
      return readFileSync(join(dir, 'sessions'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => line.replace(/ You were started.*/, ''));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test('a deep review starts when 3 wait, or when there is nothing else to do', () => {
    const drive = '1 /drive pi 2';
    const review = 'review /review-builds the deep reviews of PRs #12.';
    expect(deepReviews(3, 'DRIVE: CONTINUE')).toEqual([review, drive, drive]);
    expect(deepReviews(2, 'DRIVE: CONTINUE')).toEqual([drive, drive, drive]);
    expect(deepReviews(1, 'DRIVE: IDLE')).toEqual([drive, review, drive]);
  });

  /** Runs the Pi driver in a stubbed container: `sessions` are what Pi says in turn, the last one again and again. */
  function piDriver(
    sessions: readonly string[],
    opts: { notes?: string[]; checks?: number[]; args?: string[] } = {},
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'drive-pi-'));
    const state = join(dir, '.tactus/drive');
    const stub = (name: string, body: string) => {
      writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    };
    // Prints the nth line of a file on the nth call, and its last line from then on.
    const next = (file: string, lines: readonly (string | number)[]) => {
      writeFileSync(join(dir, file), `${lines.join('\n')}\n`);
      return `n=$(($(cat "${dir}/${file}.n" 2>/dev/null || echo 0) + 1)); echo $n > "${dir}/${file}.n"
t=$(wc -l < "${dir}/${file}"); sed -n "$((n < t ? n : t))p" "${dir}/${file}"`;
    };
    try {
      mkdirSync(state, { recursive: true });
      const notes = (opts.notes ?? []).map((what) => ({ at: 't', what }));
      writeFileSync(
        join(state, 'review-queue.json'),
        JSON.stringify({ due: { at: 't', scope: 'stale' }, notes }),
      );
      stub('git', gitStub);
      stub('pnpm', 'exit 0');
      stub('sleep', 'echo "slept $1" >> "$HOME/slept"');
      stub('pgrep', 'echo 0; exit 1');
      stub(
        'gh',
        `[ "$1" = pr ] || exit 0\n${next('checks', opts.checks ?? [0])}`,
      );
      stub(
        'node',
        `case "$1" in *drive-queue.ts) exec "${process.execPath}" "${resolve('scripts/drive-queue.ts')}" "\${@:2}" ;; esac`,
      );
      stub(
        'pi',
        `printf '%s\\n' "\${@: -1}" | head -1 >> "$HOME/prompts"\n${next('says', sessions)}`,
      );
      const done = run(['--driver', 'pi', ...(opts.args ?? [])], {
        PATH: `${dir}:${process.env['PATH'] ?? ''}`,
        HOME: dir,
      });
      const read = (file: string) =>
        existsSync(join(dir, file))
          ? readFileSync(join(dir, file), 'utf8')
          : '';
      return {
        code: done.status,
        out: done.stdout,
        prompts: read('prompts').trim().split('\n'),
        slept: read('slept'),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test('a Pi driver exits once nothing but a review is left, after looking twice', () => {
    const r = piDriver(['DRIVE: CONTINUE', 'DRIVE: IDLE'], {
      notes: ['red-team #41'],
    });
    expect(r.code).toBe(0);
    expect(r.prompts).toHaveLength(3);
    expect(r.prompts[0]).toBe(
      'Driver: pi. Agent: pi. Build limit: 1. Allow-pi-specs: 0.',
    );
    expect(r.out).toContain('note: red-team #41');
    // Nothing is due, so the scope an earlier session left isn't listed.
    expect(r.out).not.toContain('stale');
    expect(r.slept).toBe('');
  });

  test("a Pi driver waits for a PR's checks instead of exiting, and goes again when they finish", () => {
    const r = piDriver(['DRIVE: IDLE', 'DRIVE: OUTAGE'], {
      notes: ['x'],
      checks: [1, 1, 1, 0],
    });
    expect(r.slept).toBe('slept 30\nslept 30\n');
    expect(r.prompts).toHaveLength(2);
    expect(r.out).not.toContain('only reviews are left');
  });

  test('a Pi driver exits 1 when Pi or OpenRouter is out, and passes its options on', () => {
    for (const said of ['DRIVE: OUTAGE', 'Error: 402 Payment Required'])
      expect(piDriver([said]).code, said).toBe(1);
    const r = piDriver(['DRIVE: OUTAGE'], {
      args: ['--parallel', '4', '--allow-pi-specs'],
    });
    expect(r.prompts).toEqual([
      'Driver: pi. Agent: pi. Build limit: 3. Allow-pi-specs: 1.',
    ]);
  });
}
