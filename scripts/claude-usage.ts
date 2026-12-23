// Strong-model (Claude Code) spend on this repo, per session, from Claude Code's own transcripts: what each
// hardening, review, or decision session cost, and which issues it touched. The other half of an issue's
// cost is the cheap builder's (`pnpm pi:usage`, inside the devcontainer). ADR-020.
//   pnpm claude:usage                     every session of this repo
//   pnpm claude:usage --since 2026-12-01  only sessions that started on or after that UTC date
// Transcripts live in ~/.claude/projects/<the repo path with every non-alphanumeric character as "-">/.
// Claude Code records each session's running cost in `cost-state` entries; a session still open, or one
// from before those entries existed, shows tokens only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface SessionUsage {
  id: string;
  /** UTC date of the first entry. */
  day: string;
  /** The first prompt the operator typed, whitespace collapsed. */
  prompt: string;
  /** Skills the session ran (Skill tool calls and typed slash commands). */
  skills: string[];
  /** Issue numbers named in the operator's prompts, in skill arguments, or in what it wrote (`gh issue edit`, commits), ascending. */
  issues: number[];
  /** Claude Code's own total, or undefined when the session has no cost-state entry. */
  costUSD: number | undefined;
  /** Billed tokens per model, from each API response's usage (counted once per message id). */
  tokens: Record<
    string,
    { input: number; cacheWrite: number; cacheRead: number; output: number }
  >;
}

interface Entry {
  type?: string;
  timestamp?: string;
  isMeta?: boolean;
  totalCostUSD?: number;
  message?: {
    id?: string;
    model?: string;
    content?: unknown;
    usage?: {
      input_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
      output_tokens?: number;
    };
  };
}

function parts(
  content: unknown,
): { type?: string; text?: string; name?: string; input?: unknown }[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? (content as { type?: string }[]) : [];
}

/** Text the operator typed (not tool results, not harness-injected reminders). */
function typed(entry: Entry): string {
  if (entry.type !== 'user' || entry.isMeta === true) return '';
  return parts(entry.message?.content)
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join(' ')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .trim();
}

const ISSUE_REF = /(?<![\w/])#(\d{1,5})\b/g;

/** One session's usage, from its transcript (JSONL). */
export function sessionUsage(id: string, jsonl: string): SessionUsage {
  const entries: Entry[] = [];
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as Entry);
    } catch {
      // A session being written can end in a partial line.
    }
  }
  const skills = new Set<string>();
  const issues = new Set<number>();
  const addIssues = (text: string) => {
    for (const m of text.matchAll(ISSUE_REF)) issues.add(Number(m[1]));
  };
  let prompt = '';
  let costUSD: number | undefined;
  const seen = new Set<string>();
  const tokens: SessionUsage['tokens'] = {};

  for (const e of entries) {
    if (e.type === 'cost-state' && typeof e.totalCostUSD === 'number')
      costUSD = Math.max(costUSD ?? 0, e.totalCostUSD);
    const text = typed(e);
    if (text) {
      const command = /<command-name>\/?([\w:-]+)<\/command-name>/.exec(
        text,
      )?.[1];
      const args =
        /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? '';
      if (command !== undefined && command !== 'clear') {
        skills.add(command);
        for (const n of args.matchAll(/\b\d{1,5}\b/g)) issues.add(Number(n[0]));
      }
      if (command === undefined) addIssues(text);
      if (!prompt && command !== 'clear')
        prompt = text
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
    }
    if (e.type !== 'assistant') continue;
    for (const p of parts(e.message?.content)) {
      if (
        p.type !== 'tool_use' ||
        typeof p.input !== 'object' ||
        p.input === null
      )
        continue;
      const input = p.input as {
        skill?: unknown;
        args?: unknown;
        command?: unknown;
      };
      if (p.name === 'Skill') {
        if (typeof input.skill === 'string') skills.add(input.skill);
        if (typeof input.args === 'string')
          for (const n of input.args.matchAll(/\b\d{1,5}\b/g))
            issues.add(Number(n[0]));
      }
      // The issues a session wrote to: `gh issue edit 41 …`, or a commit naming `(#41)`. Not `gh issue view`:
      // a hardening session surveys a dozen issues to pick four.
      if (typeof input.command === 'string') {
        for (const m of input.command.matchAll(
          /\bgh\s+issue\s+(?:edit|comment|close)\s+(\d{1,5})\b/g,
        ))
          issues.add(Number(m[1]));
        if (/\bgit\s+commit\b/.test(input.command)) addIssues(input.command);
      }
    }
    const usage = e.message?.usage;
    const messageId = e.message?.id;
    // `<synthetic>` marks messages Claude Code wrote itself (an interrupted turn); nothing was billed.
    if (
      !usage ||
      messageId === undefined ||
      seen.has(messageId) ||
      e.message?.model === '<synthetic>'
    )
      continue;
    seen.add(messageId);
    const model = e.message?.model ?? '?';
    const t = (tokens[model] ??= {
      input: 0,
      cacheWrite: 0,
      cacheRead: 0,
      output: 0,
    });
    t.input += usage.input_tokens ?? 0;
    t.cacheWrite += usage.cache_creation_input_tokens ?? 0;
    t.cacheRead += usage.cache_read_input_tokens ?? 0;
    t.output += usage.output_tokens ?? 0;
  }
  return {
    id,
    day: (entries.find((e) => e.timestamp)?.timestamp ?? '').slice(0, 10),
    prompt,
    skills: [...skills].sort(),
    issues: [...issues].sort((a, b) => a - b),
    costUSD,
    tokens,
  };
}

/** The transcript folder Claude Code uses for a repo checked out at `root` (an absolute path). */
export function projectDir(root: string, home: string): string {
  return join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
}

const k = (n: number) =>
  n >= 10_000 ? `${String(Math.round(n / 1000))}k` : String(n);

/** A table, oldest session first, with a total. */
export function report(sessions: SessionUsage[]): string {
  const rows = [...sessions].sort(
    (a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id),
  );
  const lines = rows.map((s) => {
    const cost =
      s.costUSD === undefined
        ? '      ?'
        : `$${s.costUSD.toFixed(2).padStart(6)}`;
    const models = Object.entries(s.tokens)
      .map(
        ([m, t]) =>
          `${m.replace(/^claude-/, '')} ${k(t.output)} out/${k(t.cacheRead + t.cacheWrite + t.input)} in`,
      )
      .join(', ');
    const issues = s.issues.length
      ? s.issues.map((n) => `#${String(n)}`).join(' ')
      : '-';
    const skills = s.skills.length ? ` [${s.skills.join(', ')}]` : '';
    return `${s.day}  ${s.id.slice(0, 8)}  ${cost}  ${issues}${skills}\n      ${s.prompt.slice(0, 110)}\n      ${models || '(no calls)'}`;
  });
  const total = rows.reduce((sum, s) => sum + (s.costUSD ?? 0), 0);
  const unknown = rows.filter((s) => s.costUSD === undefined).length;
  lines.push(
    `total $${total.toFixed(2)} over ${String(rows.length)} sessions${unknown ? ` (${String(unknown)} without a cost yet)` : ''}`,
  );
  return lines.join('\n');
}

function main(): void {
  const args = process.argv.slice(2);
  const sinceAt = args.indexOf('--since');
  const since = sinceAt >= 0 ? (args[sinceAt + 1] ?? '') : '';
  const dir = projectDir(process.cwd(), homedir());
  if (!existsSync(dir)) {
    process.stdout.write(`No Claude Code transcripts in ${dir}\n`);
    return;
  }
  const sessions = readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) =>
      sessionUsage(
        f.replace(/\.jsonl$/, ''),
        readFileSync(join(dir, f), 'utf8'),
      ),
    )
    .filter((s) => Object.keys(s.tokens).length > 0 && s.day >= since);
  process.stdout.write(`${report(sessions)}\n`);
}

if (import.meta.main) main();
