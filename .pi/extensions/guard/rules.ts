// The decisions behind the guard (index.ts), kept pure so scripts/guard-rules.test.ts can pin them.

export type Decision =
  | { action: 'allow' }
  | { action: 'block'; reason: string }
  | { action: 'ask'; what: string };

export interface ToolCall {
  toolName: string;
  /** Repo-relative, forward slashes (read, write, edit). */
  path?: string | undefined;
  /** bash */
  command?: string | undefined;
}

/** Need the operator's yes. Mirrors .github/CODEOWNERS; scripts/review-gates.test.ts checks that. */
export const OPERATOR_PATHS = [
  '.github/',
  'infra/',
  'scripts/',
  'apps/api/src/auth/',
  'packages/audience/',
  'packages/commands/src/people/go-live-gates.ts',
  'eslint.config.js',
  'eslint.hard-rules.config.js',
  'tooling/eslint-plugin-tactus/',
  'pnpm-workspace.yaml',
  'renovate.json',
  'AGENTS.md',
  // Settled decisions and the agent harness itself.
  'docs/technical-design.md',
  'docs/product-requirements.md',
  'docs/decisions/',
  '.pi/',
  '.agents/',
  '.claude/',
  '.devcontainer/',
] as const;

const UNREADABLE: readonly [RegExp, string][] = [
  [
    /^packages\/db\/migrations\/meta\/\d+_snapshot\.json$/,
    'Drizzle snapshots are thousands of generated lines. Read the schema in packages/db/src/schema instead, and regenerate with `pnpm --filter @tactus/db db:generate`.',
  ],
  [
    /^pnpm-lock\.yaml$/,
    'The lockfile is generated. Use `pnpm why <pkg>` or the package.json files; regenerate with `pnpm install`.',
  ],
  [
    /^packages\/api-client\/(openapi\.json|src\/generated\/)/,
    'The API client is generated. Read the routes in apps/api/src; regenerate with `pnpm --filter @tactus/api generate:openapi`.',
  ],
];

/** Never allowed. */
const BASH_REFUSED: readonly [RegExp, string][] = [
  [
    /\bgit\s+push\b[^\n]*(--force|\s-f\b|\s\+\S)/,
    'force-push rewrites shared history',
  ],
  [/--no-verify\b/, 'hooks and checks are never skipped'],
  [
    /\bgit\s+rebase\s+(-i|--interactive)\b/,
    'interactive rebase needs a terminal',
  ],
  [
    // `gh auth status` is fine; `token` prints the credential, the rest change who gh is.
    /\bgh\s+(secret|auth\s+(token|login|logout|refresh|switch|setup-git)|repo\s+(delete|edit|rename))\b/,
    'operator-only GitHub action',
  ],
  [
    // `2>&1` is fine. A pipe or a redirect to a file shows nothing until the run exits: #58's
    // builder piped it into tail, a hung run sat silent for 20 minutes, and then it redirected instead.
    /\bpnpm\s+(?:run\s+)?verify\b(?:[^\n|;&>]|\d*>&\d)*(?:\||&>|>(?!&))/,
    'run `pnpm verify` as is: it already prints only failures, and a pipe or a redirect hides its progress until it exits',
  ],
  [
    /\b(cat|head|tail|less|more|sed|awk|grep|rg)\b[^\n|;&]*_snapshot\.json/,
    'Drizzle snapshots are generated; read packages/db/src/schema instead',
  ],
];

/** Allowed only with the operator's yes: these discard or rewrite work, or change the tracker. */
const BASH_ASK: readonly [RegExp, string][] = [
  [/\bgit\s+reset\s+--hard\b/, 'git reset --hard'],
  [/\bgit\s+clean\s+-[a-z]*f/, 'git clean'],
  [
    /\bgit\s+(checkout\s+--\s|restore\s+(?!--staged)\S)/,
    'discarding uncommitted changes',
  ],
  [/\bgit\s+commit\b[^\n]*--amend\b/, 'amending a commit'],
  [
    /\bgh\s+(issue\s+(close|delete|edit)|project\s|api\s+-X\s*(DELETE|PATCH|PUT|POST))/,
    'changing GitHub issues or the project',
  ],
];

/** Shell operations that write files. Redirects to /dev/null or between descriptors don't count. */
const BASH_WRITES =
  /(>|\btee\b|\bsed\s+-i|\bmv\b|\brm\b|\bcp\b|\btruncate\b|\bperl\s+-i)/;
const HARMLESS_REDIRECTS = /\d*>>?\s*&\d|\d*>>?\s*\/dev\/null/g;
const MIGRATION_PATHS = /packages\/db\/migrations\/[\w./-]+/g;

export function isOperatorPath(path: string): boolean {
  return OPERATOR_PATHS.some((p) =>
    p.endsWith('/') ? path.startsWith(p) : path === p,
  );
}

function landedMigrationMessage(path: string): string {
  return `${path} is a landed migration and is immutable. Add a new migration instead (skill tactus-table).`;
}

/**
 * Decides one tool call. `isLanded(path)` says whether a migrations file exists on origin/main.
 * `_journal.json` only grows, so it is never "landed" for this purpose.
 */
export function decide(
  call: ToolCall,
  isLanded: (path: string) => boolean,
): Decision {
  const landed = (path: string) =>
    path.startsWith('packages/db/migrations/') &&
    !path.endsWith('_journal.json') &&
    isLanded(path);

  if (call.toolName === 'read' && call.path) {
    for (const [pattern, reason] of UNREADABLE)
      if (pattern.test(call.path)) return { action: 'block', reason };
  }

  if ((call.toolName === 'write' || call.toolName === 'edit') && call.path) {
    if (landed(call.path))
      return { action: 'block', reason: landedMigrationMessage(call.path) };
    if (isOperatorPath(call.path)) return { action: 'ask', what: call.path };
  }

  if (call.toolName === 'bash' && call.command) {
    const command = call.command;
    // Quote what matched: a refused compound command runs none of its parts, and without the
    // fragment a model blames the wrong one (it once took `gh issue view` for operator-only).
    for (const [pattern, why] of BASH_REFUSED) {
      const match = pattern.exec(command)?.[0];
      if (match !== undefined)
        return {
          action: 'block',
          reason: `Refused \`${match.trim()}\`: ${why}. Nothing in this command ran; run the other parts on their own.`,
        };
    }
    for (const [pattern, what] of BASH_ASK)
      if (pattern.test(command)) return { action: 'ask', what };
    if (BASH_WRITES.test(command.replace(HARMLESS_REDIRECTS, ''))) {
      for (const path of command.match(MIGRATION_PATHS) ?? [])
        if (landed(path))
          return { action: 'block', reason: landedMigrationMessage(path) };
      const named = OPERATOR_PATHS.find((p) => command.includes(p));
      if (named) return { action: 'ask', what: `${named} (via bash)` };
    }
  }

  return { action: 'allow' };
}
