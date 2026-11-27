// Fails if a change edits, deletes, or renames a migration that already landed (packages/db/README.md):
// a landed migration may already be applied somewhere, so a fix is always a new migration.
// Usage: node scripts/check-migrations.ts [base]. The base defaults to $MIGRATIONS_BASE, then origin/main.
// Without a second revision, git compares the base with the working tree, so uncommitted edits count too.
import { execFileSync } from 'node:child_process';

const DIR = 'packages/db/migrations/';
/** SQL migrations and Drizzle Kit's per-migration snapshots. `_journal.json` only grows, so it may change. */
const LANDED =
  /^packages\/db\/migrations\/(?:[^/]+\.sql|meta\/\d+_snapshot\.json)$/;

/** Parses `git diff --name-status` output into the landed migration files it edits, deletes, or renames. */
export function landedEdits(nameStatus: string): string[] {
  const found: string[] = [];
  for (const line of nameStatus.split(/\r?\n/)) {
    const [status = '', path = ''] = line.split('\t');
    if (/^[MDR]/.test(status) && LANDED.test(path)) found.push(path);
  }
  return found;
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function resolveBase(requested: string | undefined): string {
  const base = requested && !/^0+$/.test(requested) ? requested : 'origin/main';
  try {
    git('rev-parse', '--verify', '--quiet', `${base}^{commit}`);
    return base;
  } catch {
    return 'HEAD^';
  }
}

if (import.meta.main) {
  const base = resolveBase(process.argv[2] ?? process.env['MIGRATIONS_BASE']);
  const edits = landedEdits(
    git('diff', '--name-status', '--find-renames', base, '--', DIR),
  );
  for (const path of edits) {
    console.error(
      `${path}: landed migrations are immutable. Revert this change and add a new migration instead (pnpm --filter @tactus/db db:generate).`,
    );
  }
  if (edits.length > 0) process.exit(1);
}
