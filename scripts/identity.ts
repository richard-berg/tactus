// Git author identities for the agent harness: who committed is the harness and model, never a generic
// agent@/driver@ address (ADR-020). Versions and `-latest` stay out of them, so a model
// upgrade doesn't split one reviewer's history in two.
export type Harness = 'pi' | 'claude';
export type Role = 'agent' | 'driver';

/** The default model for Pi runs (scripts/pi-runs.ts and scripts/drive.sh) unless PI_* overrides it. */
export const DEFAULT_PI_MODEL = 'deepseek-flash-latest';
/** The default driver model for Claude unless DRIVE_MODEL overrides it. */
export const DEFAULT_CLAUDE_MODEL = 'sonnet';

export interface CommitIdentity {
  name: string;
  email: string;
}

/** The model id to pass to the harness: the caller's choice, or the harness default. */
export function modelFor(harness: Harness, model: string | undefined): string {
  const trimmed = model?.trim() ?? '';
  if (trimmed !== '') return trimmed;
  return harness === 'pi' ? DEFAULT_PI_MODEL : DEFAULT_CLAUDE_MODEL;
}

/** A model's family name: no provider, thinking tag, version, date, or `-latest`. */
export function modelLabel(model: string | undefined): string {
  const raw = (model ?? '').trim().toLowerCase();
  if (raw === '') return '';
  const last = raw.split('/').at(-1) ?? raw;
  const withoutTag = last.replace(/:[a-z0-9._-]+$/i, '');
  const tokens = withoutTag
    .split(/[^a-z0-9.]+/)
    .filter((token) => token !== '')
    .filter((token) => token !== 'latest' && !/^v?\d/.test(token));
  if (tokens[0] === 'claude' && tokens.length > 1) tokens.shift();
  return (
    tokens.length > 0 ? tokens : withoutTag.split(/[^a-z0-9]+/).filter(Boolean)
  )
    .join('-')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** The commit author and committer for one harness, model, and role. */
export function commitIdentity(
  harness: Harness,
  model: string | undefined,
  role: Role,
): CommitIdentity {
  const label = modelLabel(modelFor(harness, model));
  const harnessLabel = harness === 'pi' ? 'Pi' : 'Claude';
  const local = [harness, label].filter((part) => part !== '').join('-');
  return {
    name: `Tactus ${role} (${harnessLabel}, ${label})`,
    email: `${local}@jointactus.com`,
  };
}

if (import.meta.main) {
  const [harness, role, model] = process.argv.slice(2);
  if (
    (harness !== 'pi' && harness !== 'claude') ||
    (role !== 'agent' && role !== 'driver')
  ) {
    process.stderr.write(
      'usage: node scripts/identity.ts <pi|claude> <agent|driver> [model]\n',
    );
    process.exit(2);
  }
  const identity = commitIdentity(harness, model, role);
  process.stdout.write(`${identity.name}\t${identity.email}\n`);
}
