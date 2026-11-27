// Pi has no permission system, and work lands directly on main, so CODEOWNERS can't protect anything.
// This extension is the gate instead (ADR-020, ADR-021). The rules are in rules.ts:
//   - Operator-owned paths (mirroring .github/CODEOWNERS, plus the ADRs and the agent harness) need a
//     human yes in an interactive session and are refused in an unattended one.
//   - Landed migrations are refused outright; new migration files are fine.
//   - Huge generated files are refused for reading, with a pointer to what to read instead.
//   - Force-pushes and skipped hooks are refused; discarding work or editing the tracker needs a yes.
// The agent can't edit these files without a human yes either (.pi/ is protected).
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { execFileSync } from 'node:child_process';
import { relative, resolve, sep } from 'node:path';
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

export default function guard(pi: ExtensionAPI) {
  pi.on('tool_call', async (event, ctx) => {
    const input = event.input as { path?: string; command?: string };
    const decision = decide(
      {
        toolName: event.toolName,
        path: input.path === undefined ? undefined : repoPath(input.path),
        command: input.command,
      },
      isLanded,
    );
    if (decision.action === 'allow') return undefined;
    if (decision.action === 'block')
      return { block: true, reason: decision.reason };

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
