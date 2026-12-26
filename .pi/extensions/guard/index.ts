// Pi has no permission system, and its builds land without a person reading each one, so this extension is the
// gate (ADR-020, ADR-021). The rules are in rules.ts, pinned by scripts/guard-rules.test.ts:
//   - Operator-owned paths (mirroring .github/CODEOWNERS, plus the ADRs and the agent harness) need a
//     human yes in an interactive session and are refused in an unattended one.
//   - Landed migrations are refused outright; new migration files are fine.
//   - Huge generated files are refused for reading, with a pointer to what to read instead.
//   - Force-pushes, pushes to main, skipped hooks, and `git add -A` are refused; discarding work, changing
//     dependencies, or editing the tracker needs a yes.
// A protected doc edit whose text is exactly the brief's needs no yes (brief.ts). The brief is read once per session,
// when `/issue <n>` starts it (or from TACTUS_BRIEF_FILE, which scripts/pi-runs.ts sets for unattended runs), so a
// later edit to the issue can't widen it.
// The agent can't edit these files without a human yes either (.pi/ is protected).
// In a Pi driver's session (TACTUS_PI_DRIVER=1, scripts/drive.sh) the rules are scripts/driver-guard.ts's instead: the
// ones Claude's driver has, plus the paths a Pi driver may not change. Its pushes are checked by what the branch changes.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import {
  type DriverOptions,
  type Verdict,
  decide as decideDriver,
  lockedChanges,
  lockedForPi,
  pushedRef,
} from '../../../scripts/driver-guard.ts';
import { approveFromBrief, briefOf } from './brief.ts';
import { decide } from './rules.ts';

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
}).trim();

function repoPath(path: string): string {
  return relative(ROOT, resolve(ROOT, path)).split(sep).join('/');
}

function isLanded(path: string): boolean {
  try {
    execFileSync('git', ['cat-file', '-e', `origin/main:${path}`], {
      cwd: ROOT,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/** The Agent brief of a GitHub issue labeled agent-brief, or undefined. */
function fetchBrief(issue: string): string | undefined {
  try {
    const raw = execFileSync(
      'gh',
      ['issue', 'view', issue, '--json', 'body,labels'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const json = JSON.parse(raw) as {
      body?: string;
      labels?: { name?: string }[];
    };
    if (!(json.labels ?? []).some((l) => l.name === 'agent-brief'))
      return undefined;
    return briefOf(json.body ?? '');
  } catch {
    return undefined;
  }
}

function briefFromFile(): string | undefined {
  const file = process.env['TACTUS_BRIEF_FILE'];
  if (!file) return undefined;
  try {
    return briefOf(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** A push by a Pi driver: refused when the branch changes a locked path, however the change was made. */
function checkPush(ref: string, options: DriverOptions): Verdict {
  let changes: string;
  try {
    const args = [
      '-c',
      'core.quotePath=false',
      'diff',
      '--name-status',
      '-M100%',
      `origin/main...${ref}`,
    ];
    changes = execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return {
      action: 'block',
      reason: `Refused the push: couldn't compare ${ref} with origin/main. Is that its name?`,
    };
  }
  const locked = lockedChanges(changes, options);
  if (locked.length === 0) return { action: 'allow' };
  const list = locked.map((l) => `${l.path} (${l.why})`).join('; ');
  return {
    action: 'block',
    reason: `Refused the push: ${ref} changes what a Pi driver may not: ${list}. Take it out of the branch, or leave the issue for Claude or the operator.`,
  };
}

function decideForPiDriver(call: {
  toolName: string;
  path?: string | undefined;
  command?: string;
}): Verdict {
  const options: DriverOptions = {
    harness: 'pi',
    allowPiSpecs: process.env['TACTUS_ALLOW_PI_SPECS'] === '1',
    root: ROOT.split(sep).join('/'),
  };
  if (call.toolName === 'bash' || call.toolName === 'powershell') {
    const command = call.command ?? '';
    const verdict = decideDriver(command, options);
    const ref = pushedRef(command);
    return verdict.action === 'allow' && ref !== undefined
      ? checkPush(ref, options)
      : verdict;
  }
  if (
    (call.toolName === 'write' || call.toolName === 'edit') &&
    call.path !== undefined
  ) {
    const why = lockedForPi(call.path, options);
    if (why !== undefined)
      return {
        action: 'block',
        reason: `Refused writing ${call.path}: ${why}.`,
      };
  }
  return { action: 'allow' };
}

export default function guard(pi: ExtensionAPI) {
  const driver = process.env['TACTUS_PI_DRIVER'] === '1';
  let brief = briefFromFile();

  pi.on('input', async (event) => {
    if (driver) return { action: 'continue' as const };
    const issue = /^\s*\/issue\s+(\d+)\b/.exec(event.text)?.[1];
    if (issue !== undefined && brief === undefined) brief = fetchBrief(issue);
    return { action: 'continue' as const };
  });

  pi.on('tool_call', async (event, ctx) => {
    // A shared devcontainer clone is a launcher, never an editing surface.
    if (['write', 'edit', 'bash', 'powershell'].includes(event.toolName)) {
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
      if (
        git('remote') &&
        (git('rev-parse', '--absolute-git-dir') ===
          git('rev-parse', '--path-format=absolute', '--git-common-dir') ||
          git('branch', '--show-current') === 'main')
      )
        return {
          block: true,
          reason:
            'Start Pi in a private linked worktree from scripts/agent-worktree.sh.',
        };
      if (
        (event.toolName === 'write' || event.toolName === 'edit') &&
        'path' in event.input &&
        typeof event.input.path === 'string' &&
        repoPath(event.input.path).startsWith('../')
      )
        return { block: true, reason: 'Stay inside the assigned worktree.' };
    }
    const input = event.input as {
      path?: string;
      command?: string;
      edits?: { oldText?: unknown; newText?: unknown }[];
      oldText?: unknown;
      newText?: unknown;
      content?: unknown;
    };
    const path = input.path === undefined ? undefined : repoPath(input.path);
    if (driver) {
      const verdict = decideForPiDriver({
        toolName: event.toolName,
        path,
        command: input.command ?? '',
      });
      return verdict.action === 'block'
        ? { block: true, reason: verdict.reason }
        : undefined;
    }
    const decision = decide(
      {
        toolName: event.toolName,
        path,
        command: input.command,
      },
      isLanded,
    );
    if (decision.action === 'allow') return undefined;
    if (decision.action === 'block')
      return { block: true, reason: decision.reason };

    if (brief !== undefined) {
      const why = approveFromBrief(
        { ...input, toolName: event.toolName, path },
        brief,
        isLanded,
      );
      if (why !== undefined) {
        if (ctx.hasUI) ctx.ui.notify(`Approved by the brief: ${why}`, 'info');
        return undefined;
      }
    }

    const reason = `${decision.what} is operator-owned (AGENTS.md, "Protected paths"). Explain why the change is needed and ask the operator.`;
    if (!ctx.hasUI) return { block: true, reason };
    const ok = await ctx.ui.confirm(
      'Protected',
      `Allow the agent to change ${decision.what}?`,
    );
    return ok
      ? undefined
      : { block: true, reason: `The operator declined. ${reason}` };
  });
}
