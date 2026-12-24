// Builds the OpenVEX document attached to a release from Grype's JSON report (#24). Uses Node built-ins
// only, so it runs with type stripping and no install.
// Usage: node scripts/grype-vex.ts --scan grype.json --out openvex.json --product <IRI> --digest sha256:...
import { readFileSync, writeFileSync } from 'node:fs';

interface Component {
  '@id': string;
}

interface Product extends Component {
  hashes: { 'sha-256': string };
  subcomponents: Component[];
}

interface Statement {
  vulnerability: { name: string };
  products: Product[];
  status: 'under_investigation';
  status_notes: string;
}

export interface OpenVexDocument {
  '@context': 'https://openvex.dev/ns/v0.2.0';
  '@id': string;
  author: string;
  role: string;
  timestamp: string;
  version: number;
  statements: Statement[];
}

export interface VexOptions {
  /** IRI for this release, such as its GitHub release URL. */
  product: string;
  /** The image manifest digest, as sha256:<64 hex>. */
  digest: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

/** Whether an applied ignore rule is .grype.yaml's one policy rule: `wont-fix` findings in deb packages. */
export function isDebWontFixRule(rule: Record<string, unknown>): boolean {
  return (
    rule['fix-state'] === 'wont-fix' && field(rule['package'], 'type') === 'deb'
  );
}

/** Whether Grype ignored this match under that rule. */
export function ignoredAsDebWontFix(match: Record<string, unknown>): boolean {
  if (field(field(match, 'artifact'), 'type') !== 'deb') return false;
  return records(match['appliedIgnoreRules']).some(isDebWontFixRule);
}

/** Converts a Grype JSON report into an OpenVEX document for the release. */
export function openvexFromGrype(
  report: unknown,
  options: VexOptions,
): OpenVexDocument {
  if (!isRecord(report)) throw new Error('Grype report must be a JSON object');
  const timestamp = field(field(report, 'descriptor'), 'timestamp');
  if (typeof timestamp !== 'string' || timestamp === '')
    throw new Error('Grype report has no timestamp');
  if (!/^https?:\/\/\S+$/.test(options.product))
    throw new Error('Product must be an HTTP(S) IRI');
  const digest = /^sha256:([0-9a-f]{64})$/.exec(options.digest)?.[1];
  if (digest === undefined)
    throw new Error(
      'Digest must be sha256 followed by 64 lowercase hex digits',
    );

  const packages = new Map<string, Set<string>>();
  for (const match of records(report['ignoredMatches'])) {
    if (!ignoredAsDebWontFix(match)) continue;
    const id = field(field(match, 'vulnerability'), 'id');
    if (typeof id !== 'string' || id === '')
      throw new Error('An ignored match has no vulnerability id');
    const purl = field(field(match, 'artifact'), 'purl');
    if (typeof purl !== 'string' || purl === '')
      throw new Error('An ignored match has no package URL');
    const set = packages.get(id) ?? new Set<string>();
    set.add(purl);
    packages.set(id, set);
  }

  const statements = [...packages]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, purls]): Statement => ({
      vulnerability: { name },
      products: [
        {
          '@id': options.product,
          hashes: { 'sha-256': digest },
          subcomponents: [...purls]
            .sort((a, b) => a.localeCompare(b))
            .map((id) => ({ '@id': id })),
        },
      ],
      // Nobody has assessed these one by one, so claim neither `affected` nor `not_affected`.
      status: 'under_investigation',
      status_notes:
        'Debian had published no fix for this release when the image was scanned. Exploitability in this image has not been assessed.',
    }));

  return {
    '@context': 'https://openvex.dev/ns/v0.2.0',
    '@id': `${options.product}#openvex`,
    author: 'Tactus',
    role: 'Document Creator',
    timestamp,
    version: 1,
    statements,
  };
}

export function option(args: string[], name: string): string {
  const index = args.indexOf(name);
  const value = index < 0 ? undefined : args[index + 1];
  if (value === undefined || value.startsWith('--'))
    throw new Error('Missing required option');
  return value;
}

function main(args: string[]): number {
  try {
    const scanFile = option(args, '--scan');
    const outputFile = option(args, '--out');
    const product = option(args, '--product');
    const digest = option(args, '--digest');
    let report: unknown;
    try {
      report = JSON.parse(readFileSync(scanFile, 'utf8'));
    } catch {
      // A JSON.parse error quotes its input.
      throw new Error('Cannot read the Grype JSON report');
    }
    const document = openvexFromGrype(report, { product, digest });
    writeFileSync(outputFile, `${JSON.stringify(document, null, 2)}\n`);
    return 0;
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'Cannot build OpenVEX document',
    );
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
