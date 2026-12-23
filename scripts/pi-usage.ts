// Pi usage for this repo, from Pi's own session logs: cost, tokens, and cache-hit rate per day, model,
// and issue. The cache-hit rate matters most: DeepSeek's cached input is ~1/50 the price, so a drop
// means something is breaking the prompt prefix (or OpenRouter is routing away from DeepSeek).
//   pnpm pi:usage                     this repo, every session
//   pnpm pi:usage --since 2026-12-01  only calls on or after that UTC date
//   pnpm pi:usage --all               every project on this machine (grouped by project too)
// Sessions live in $PI_CODING_AGENT_DIR/sessions, else ~/.pi/agent/sessions. Inside the devcontainer
// they're on its own volume, so run it there to see container sessions. Unattended builds (`pnpm pi:runs`)
// run in worktrees outside the repo, but their sessions sit in sessions/runs/<issue>/, so they count too.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface Call {
  project: string;
  issue: string;
  day: string;
  model: string;
  input: number;
  cacheRead: number;
  output: number;
  cost: number;
  estimated: boolean;
}

interface Entry {
  type?: string;
  cwd?: string;
  timestamp?: string;
  message?: {
    role?: string;
    model?: string;
    content?: unknown;
    usage?: {
      input?: number;
      cacheRead?: number;
      output?: number;
      cost?: { total?: number; totalFromProvider?: boolean };
    };
  };
}

const ISSUE = /\bissue #(\d+)\b/i;

function text(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part: unknown) =>
      typeof part === 'object' && part !== null && 'text' in part
        ? String(part.text)
        : '',
    )
    .join(' ');
}

/** The issue of an unattended build's session, from its path under sessions/ (runs/<issue>/…), if it is one. */
export function runsIssue(relativePath: string): string | undefined {
  return /^runs[\\/](\d+)[\\/]/.exec(relativePath)?.[1];
}

/** The billed calls in one session file (every branch of the session tree was billed). */
export function sessionCalls(jsonl: string): Call[] {
  const entries: Entry[] = [];
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as Entry);
    } catch {
      // A session being written can end in a partial line.
    }
  }
  const project = entries.find((e) => e.type === 'session')?.cwd ?? '?';
  const issueMatch = entries
    .filter((e) => e.message?.role === 'user')
    .map((e) => ISSUE.exec(text(e.message?.content))?.[1])
    .find((n) => n !== undefined);
  const issue = issueMatch === undefined ? '(none)' : `#${issueMatch}`;
  return entries.flatMap((e) => {
    const usage = e.message?.usage;
    if (e.message?.role !== 'assistant' || !usage) return [];
    return [
      {
        project,
        issue,
        day: (e.timestamp ?? '').slice(0, 10),
        model: e.message.model ?? '?',
        input: usage.input ?? 0,
        cacheRead: usage.cacheRead ?? 0,
        output: usage.output ?? 0,
        cost: usage.cost?.total ?? 0,
        estimated: usage.cost?.totalFromProvider !== true,
      },
    ];
  });
}

export interface Row {
  key: string;
  calls: number;
  input: number;
  cacheRead: number;
  output: number;
  cost: number;
  cacheHit: number;
}

/** Totals per key, most expensive first. `cacheHit` is cached input / all input, 0–1. */
export function summarize(calls: Call[], keyOf: (c: Call) => string): Row[] {
  const rows = new Map<string, Row>();
  for (const c of calls) {
    const key = keyOf(c);
    const row = rows.get(key) ?? {
      key,
      calls: 0,
      input: 0,
      cacheRead: 0,
      output: 0,
      cost: 0,
      cacheHit: 0,
    };
    row.calls += 1;
    row.input += c.input;
    row.cacheRead += c.cacheRead;
    row.output += c.output;
    row.cost += c.cost;
    rows.set(key, row);
  }
  return [...rows.values()]
    .map((r) => ({
      ...r,
      cacheHit:
        r.input + r.cacheRead === 0 ? 0 : r.cacheRead / (r.input + r.cacheRead),
    }))
    .sort((a, b) => b.cost - a.cost || a.key.localeCompare(b.key));
}

const tokens = (n: number) =>
  n >= 1e6
    ? `${(n / 1e6).toFixed(1)}M`
    : n >= 1e3
      ? `${(n / 1e3).toFixed(0)}k`
      : String(n);

function table(title: string, rows: Row[]): string {
  const header = [
    '',
    'calls',
    'input',
    'cached',
    'output',
    'cache hit',
    'cost',
  ];
  const body = rows.map((r) => [
    r.key,
    String(r.calls),
    tokens(r.input),
    tokens(r.cacheRead),
    tokens(r.output),
    `${(r.cacheHit * 100).toFixed(0)}%`,
    `$${r.cost.toFixed(4)}`,
  ]);
  const widths = header.map((_, i) =>
    Math.max(...[header, ...body].map((cells) => (cells[i] ?? '').length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, i) =>
        i === 0 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0),
      )
      .join('  ');
  return [`## ${title}`, line(header), ...body.map(line)].join('\n');
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const since = args[args.indexOf('--since') + 1];
  const root = resolve(
    execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
    }).trim(),
  );
  const sessions = join(
    process.env['PI_CODING_AGENT_DIR'] ?? join(homedir(), '.pi', 'agent'),
    'sessions',
  );
  const calls = readdirSync(sessions, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.jsonl'))
    .flatMap((name) => {
      const calls = sessionCalls(readFileSync(join(sessions, name), 'utf8'));
      const issue = runsIssue(name);
      // pi:runs builds this repo, in a worktree: count it as the repo, under the issue it built.
      return issue === undefined
        ? calls
        : calls.map((c) => ({ ...c, project: root, issue: `#${issue}` }));
    })
    .filter((c) => all || resolve(c.project) === root)
    .filter(
      (c) =>
        !args.includes('--since') || (since !== undefined && c.day >= since),
    );

  if (calls.length === 0) {
    console.log(
      `No Pi calls found in ${sessions}${all ? '' : ` for ${root}`}.`,
    );
    process.exit(0);
  }
  const total = summarize(calls, () => 'total')[0];
  const sections = [
    ...(all
      ? [
          table(
            'By project',
            summarize(calls, (c) => c.project),
          ),
        ]
      : []),
    table(
      'By issue',
      summarize(calls, (c) => c.issue),
    ),
    table(
      'By model',
      summarize(calls, (c) => c.model),
    ),
    table(
      'By day',
      summarize(calls, (c) => c.day).sort((a, b) => b.key.localeCompare(a.key)),
    ),
  ];
  console.log(sections.join('\n\n'));
  const estimated = calls.filter((c) => c.estimated).length;
  console.log(
    `\nTotal: $${(total?.cost ?? 0).toFixed(4)} over ${String(calls.length)} calls, ${((total?.cacheHit ?? 0) * 100).toFixed(0)}% of input from cache.` +
      (estimated > 0
        ? ` ${String(estimated)} call(s) had no provider-reported cost; their cost is Pi's estimate.`
        : ''),
  );
}
