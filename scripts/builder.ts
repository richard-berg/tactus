// One unattended build by one model, on either harness, and how it is judged (ADR-020).
// One attempt, then one retry that is told why the first failed. scripts/pi-runs.ts runs the driver's Pi builds with it.
// It can run Claude builds too, unused here: it's kept the same as honest-onions' copy, whose bakeoff.ts needs them.
import { execFileSync, spawn } from 'node:child_process';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

/** Attempts per issue: the first, and one retry. */
export const ATTEMPTS = 2;

/** A model and the harness that runs it. `id` undefined means the harness's own default model. */
export interface Model {
  harness: 'pi' | 'claude';
  id: string | undefined;
}

/** Parses "claude:sonnet" or "pi:deepseek/deepseek-v4.1-flash-1017"; a Pi id may hold colons itself. */
export function parseModel(spec: string): Model {
  const m = /^(pi|claude):(\S+)$/.exec(spec);
  if (!m)
    throw new Error(
      `"${spec}" isn't a model: write claude:<model> or pi:<provider/model>`,
    );
  return { harness: m[1] === 'pi' ? 'pi' : 'claude', id: m[2] };
}

/** What one agent session left behind. */
export interface Session {
  /** The final message. */
  text: string;
  /** Pi: dollars billed by the provider. Claude: list price, which a subscription doesn't bill. */
  costUSD: number;
  minutes: number;
  timedOut: boolean;
  /** The model never got to work, or a usage limit cut it off: not the build's fault, so it uses up no attempt. */
  outage: boolean;
}

export interface Attempt extends Session {
  k: number;
  branch: string;
  dir: string;
  sessionDir: string;
  /** Commits on the branch past its base. */
  commits: number;
  verifyOk: boolean;
  /** Lines added plus lines removed against the base. */
  changed: number;
  /** The final message's `RESULT:` line, or "(no RESULT line)". */
  result: string;
  specQuestion: boolean;
  /** Why it doesn't count beyond the fields above (an edited provided test), or "". */
  rejected: string;
}

export type Outcome = 'won' | 'outage' | 'stopped' | 'failed';

/** What an attempt came to. "stopped" is the builder's own choice: the brief needs an answer before a retry can help. */
export function outcomeOf(
  a: Pick<
    Attempt,
    | 'outage'
    | 'commits'
    | 'verifyOk'
    | 'specQuestion'
    | 'timedOut'
    | 'rejected'
    | 'result'
  >,
): Outcome {
  if (a.outage) return 'outage';
  if (a.specQuestion || a.result.startsWith('RESULT: stopped'))
    return 'stopped';
  return a.commits === 1 && a.verifyOk && !a.timedOut && a.rejected === ''
    ? 'won'
    : 'failed';
}

/** Whether to start another attempt after `tried`. With `retryStops` a stop is retried too, for when nobody will fix the brief. */
export function retries(
  tried: readonly Outcome[],
  attempts: number,
  retryStops: boolean,
): boolean {
  const last = tried.at(-1);
  if (tried.length >= attempts) return false;
  return last === 'failed' || (last === 'stopped' && retryStops);
}

/** The build prompt for one attempt: the template without its frontmatter, with its placeholders filled. */
export function promptFor(
  template: string,
  issue: number,
  briefFile: string,
  branch: string,
): string {
  return template
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replaceAll('$1', String(issue))
    .replaceAll('$BRIEF_FILE', briefFile)
    .replaceAll('$BRANCH', branch);
}

/** What a retry's prompt adds: how the attempt before it ended. */
export function retryNote(a: Attempt, verifyLog: string): string {
  const why = a.timedOut
    ? 'It ran out of time.'
    : a.rejected !== ''
      ? `It was rejected: ${a.rejected}.`
      : a.commits !== 1
        ? `It left ${String(a.commits)} commits; exactly one is needed.`
        : 'It committed, but `pnpm verify --all` failed on the commit.';
  const tail = (s: string, n: number) => s.trim().slice(-n);
  // The fence is longer than any the quoted output uses.
  const quote = (s: string) => `\`\`\`\`\`text\n${s}\n\`\`\`\`\``;
  return [
    '\n## This is the retry',
    `An earlier attempt at this brief failed, and this one is the last. You start again from the same base, without its code. ${why}`,
    ...(verifyLog.trim()
      ? ['The end of its `pnpm verify --all`:', quote(tail(verifyLog, 4000))]
      : []),
    'Its final message:',
    quote(tail(a.text, 3000) || '(none)'),
    '',
  ].join('\n');
}

/** The final message's RESULT line, and whether it holds a SPEC QUESTION block. */
export function readOutcome(output: string): {
  result: string;
  specQuestion: boolean;
} {
  const result = /^RESULT: .*$/m.exec(output)?.[0] ?? '(no RESULT line)';
  return { result, specQuestion: /^\s*SPEC QUESTION #\d+/m.test(output) };
}

/** Lines added plus removed, from `git diff --shortstat`. */
export function changedLines(shortstat: string): number {
  const n = (re: RegExp) => Number(re.exec(shortstat)?.[1] ?? 0);
  return n(/(\d+) insertions?/) + n(/(\d+) deletions?/);
}

/** Each line of a JSONL file that parses; a session killed mid-write can end in a partial line. */
function records(jsonl: string): unknown[] {
  return jsonl.split(/\r?\n/).flatMap((line) => {
    if (!line.trim().startsWith('{')) return [];
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });
}

/** What a Pi session cost and wrote: the sums over its assistant messages. A free model costs 0 but still writes. */
export function readPi(jsonl: string): { costUSD: number; output: number } {
  const total = { costUSD: 0, output: 0 };
  for (const e of records(jsonl) as {
    message?: {
      role?: string;
      usage?: { output?: number; cost?: { total?: number } };
    };
  }[]) {
    if (e.message?.role !== 'assistant') continue;
    total.costUSD += e.message.usage?.cost?.total ?? 0;
    total.output += e.message.usage?.output ?? 0;
  }
  return total;
}

/** The final message, list price, and outage of a `claude -p --output-format stream-json` transcript. */
export function readClaude(jsonl: string): {
  text: string;
  costUSD: number;
  outage: boolean;
} {
  const result = (
    records(jsonl) as {
      type?: string;
      result?: string;
      is_error?: boolean;
      total_cost_usd?: number;
    }[]
  ).findLast((e) => e.type === 'result');
  const text = result?.result ?? '';
  const costUSD = result?.total_cost_usd ?? 0;
  const limited =
    /hit your [^\n]{0,30}limit|usage limit|rate.?limit|overloaded|credit balance|please run \/login/i;
  return {
    text,
    costUSD,
    // No result line at all is a crash or a timeout, which the build answers for, unless nothing ever ran.
    outage:
      result === undefined
        ? !jsonl.includes('"type":"assistant"')
        : result.is_error === true && limited.test(text),
  };
}

export const sh = (cmd: string, args: string[], cwd?: string) =>
  execFileSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

/** The command that runs one session of `model` with `prompt`. */
export function commandFor(
  model: Model,
  prompt: string,
  sessionDir: string,
  opts: { tools?: readonly string[] } = {},
): { cmd: string; args: string[] } {
  if (model.harness === 'pi')
    return {
      cmd: 'pi',
      args: [
        '--approve',
        // The guard is named explicitly: with nobody watching, it must not depend on project discovery.
        ...['-e', '.pi/extensions/guard/index.ts'],
        '-p',
        ...['--session-dir', sessionDir],
        ...(model.id === undefined ? [] : ['--model', model.id]),
        ...(opts.tools === undefined ? [] : ['--tools', opts.tools.join(',')]),
        prompt,
      ],
    };
  // The driver's settings and guard, from this checkout: an old base may not have them. A build also needs no
  // memory, skills, subagents, or web (Pi has no subagents or web), and each would cost context on every turn.
  const settings = JSON.parse(
    readFileSync('.claude/driver-settings.json', 'utf8'),
  ) as Record<string, unknown>;
  const hook = {
    type: 'command',
    command: `node "${resolve('scripts/driver-guard.ts')}"`,
  };
  const hooks = { PreToolUse: [{ matcher: 'Bash', hooks: [hook] }] };
  return {
    cmd: 'claude',
    args: [
      ...['-p', prompt],
      ...(model.id === undefined ? [] : ['--model', model.id]),
      '--dangerously-skip-permissions',
      ...[
        '--settings',
        JSON.stringify({ ...settings, autoMemoryEnabled: false, hooks }),
      ],
      '--disable-slash-commands',
      ...['--disallowedTools', 'Agent,WebFetch,WebSearch'],
      ...['--output-format', 'stream-json', '--verbose'],
    ],
  };
}

const running = new Set<number>();

function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // It ended just now.
  }
}

/** Ctrl+C (or a kill) also ends the sessions this process started; they run in process groups of their own. */
export function stopTogether(): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      running.forEach(killGroup);
      process.exit(130);
    });
}

/** Runs a command to its end, its output in `log`. It never rejects: a command that can't start exits null. */
export function run(
  cmd: string,
  args: string[],
  opts: {
    cwd: string;
    log: string;
    env?: NodeJS.ProcessEnv;
    timeoutMin?: number;
  },
): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((done) => {
    const out = createWriteStream(opts.log);
    let timedOut = false;
    // Its own process group, so a timeout also stops what the agent started (vitest's workers most of all).
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const timer = setTimeout(
      () => {
        timedOut = true;
        if (child.pid !== undefined) killGroup(child.pid);
      },
      (opts.timeoutMin ?? 45) * 60_000,
    );
    if (child.pid !== undefined) running.add(child.pid);
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    let finished = false;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (child.pid !== undefined) running.delete(child.pid);
      out.end(() => {
        done({ code, timedOut });
      });
    };
    child.on('error', (error) => {
      out.write(`${error.message}\n`);
      finish(null);
    });
    child.on('close', finish);
  });
}

/** Runs one session of `model` in `cwd`. Its raw output goes to `<log>`; Pi keeps its transcript in `sessionDir`. */
export async function runSession(
  model: Model,
  prompt: string,
  opts: {
    cwd: string;
    sessionDir: string;
    log: string;
    env: NodeJS.ProcessEnv;
    timeoutMin: number;
    tools?: readonly string[];
  },
): Promise<Session> {
  mkdirSync(opts.sessionDir, { recursive: true });
  const { cmd, args } = commandFor(
    model,
    prompt,
    opts.sessionDir,
    opts.tools === undefined ? {} : { tools: opts.tools },
  );
  const started = performance.now();
  const { timedOut } = await run(cmd, args, opts);
  const minutes = (performance.now() - started) / 60_000;
  const raw = readFileSync(opts.log, 'utf8');
  if (model.harness === 'claude') {
    const read = readClaude(raw);
    return { ...read, minutes, timedOut, outage: read.outage && !timedOut };
  }
  const transcript = readdirSync(opts.sessionDir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => readFileSync(join(opts.sessionDir, f), 'utf8'))
    .join('\n');
  const { costUSD, output } = readPi(transcript);
  // Out of OpenRouter credit, every attempt ends at once with nothing written, or partway through.
  const broke =
    output === 0 ||
    /"errorMessage":"(402|429|5\d\d):/.test(
      transcript.trimEnd().split('\n').at(-1) ?? '',
    );
  return { text: raw, costUSD, minutes, timedOut, outage: broke && !timedOut };
}

let lastVerify: Promise<unknown> = Promise.resolve();

/**
 * `pnpm verify --all` in `dir`, one at a time across this process: side by side they fight over the CPU. A failure is
 * run once more before it counts, because tests time out on a loaded machine; the log says when that changed the answer.
 */
export function verify(dir: string, log: string): Promise<boolean> {
  const job = lastVerify.then(async () => {
    const once = async (to: string) =>
      (
        await run('pnpm', ['verify', '--all'], {
          cwd: dir,
          log: to,
          timeoutMin: 25,
        })
      ).code === 0;
    if (await once(log)) return true;
    const first = readFileSync(log, 'utf8');
    if (!(await once(log))) return false;
    writeFileSync(
      log,
      `Failed, then passed unchanged: a flaky check. The failure:\n${first}`,
    );
    return true;
  });
  lastVerify = job;
  return job;
}

export interface AttemptPlan {
  k: number;
  branch: string;
  dir: string;
  sessionDir: string;
  /** The commit the build starts from. */
  base: string;
  /** Where `<k>.log`, `<k>.out`, and `<k>.verify.log` go. */
  runDir: string;
  prompt: string;
  env: NodeJS.ProcessEnv;
  timeoutMin: number;
  /** Why a commit that passes still doesn't count, or "". */
  check?: () => string;
  /** A second look at a build that would win: why it doesn't after all, and whether the reviewer's model was out. */
  review?: () => Promise<Pick<Attempt, 'rejected' | 'outage'>>;
}

/** Runs one attempt in a worktree that is ready for it, then judges it. */
export async function attempt(model: Model, p: AttemptPlan): Promise<Attempt> {
  const at = (ext: string) => join(p.runDir, `${String(p.k)}.${ext}`);
  const session = await runSession(model, p.prompt, {
    ...p,
    cwd: p.dir,
    log: at('log'),
  });
  writeFileSync(at('out'), session.text);
  const commits = Number(
    sh('git', ['rev-list', '--count', `${p.base}..HEAD`], p.dir),
  );
  // Nothing to check without a commit.
  const verifyOk =
    commits > 0 && !session.outage && (await verify(p.dir, at('verify.log')));
  const built: Attempt = {
    ...session,
    ...readOutcome(session.text),
    k: p.k,
    branch: p.branch,
    dir: p.dir,
    sessionDir: p.sessionDir,
    commits,
    verifyOk,
    changed: changedLines(
      sh('git', ['diff', '--shortstat', p.base, 'HEAD'], p.dir),
    ),
    rejected: commits > 0 ? (p.check?.() ?? '') : '',
  };
  return p.review !== undefined && outcomeOf(built) === 'won'
    ? { ...built, ...(await p.review()) }
    : built;
}

/** Attempts one build until it wins, runs out of attempts, or needs someone. `start` sets up and runs attempt k. */
export async function build(
  start: (k: number, note: string) => Promise<Attempt>,
  opts: { attempts: number; retryStops: boolean; runDir: string },
): Promise<Attempt[]> {
  const done: Attempt[] = [];
  let note = '';
  do {
    const k = done.length + 1;
    const a = await start(k, note);
    done.push(a);
    const log = join(opts.runDir, `${String(k)}.verify.log`);
    note = retryNote(
      a,
      existsSync(log) && !a.verifyOk ? readFileSync(log, 'utf8') : '',
    );
  } while (retries(done.map(outcomeOf), opts.attempts, opts.retryStops));
  return done;
}

/** One line per attempt, for a run's summary. */
export function attemptRow(a: Attempt): string {
  return (
    `  ${String(a.k)}  ${outcomeOf(a).padEnd(7)}  ${a.branch.padEnd(16)} commits ${String(a.commits)}  ` +
    `verify ${a.verifyOk ? 'pass' : 'FAIL'}  ±${String(a.changed).padEnd(5)} $${a.costUSD.toFixed(3)}  ` +
    `${a.minutes.toFixed(0)} min  ${a.timedOut ? 'TIMED OUT ' : ''}${a.specQuestion ? 'SPEC QUESTION ' : ''}` +
    `${a.rejected ? `REJECTED (${a.rejected}) ` : ''}${a.result}`
  );
}
