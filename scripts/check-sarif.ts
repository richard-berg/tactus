// Fails when CodeQL reports an error or warning that the reviewed exceptions file doesn't accept
// (ADR-021, #19). Uses Node built-ins only, so it runs with type stripping and no install.
import { readFileSync } from 'node:fs';

export interface CodeScanningException {
  ruleId: string;
  /** Exact repo-relative path with forward slashes; no globs. */
  path: string;
  /** How many findings of the rule in the file are accepted. One more blocks. */
  count: number;
  reason: string;
}

export interface Finding {
  ruleId: string;
  path: string;
  line: number;
  level: string;
}

export interface Verdict {
  blocking: Finding[];
  /** Exceptions that accept more findings than there are, for the rules these reports ran. */
  stale: CodeScanningException[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

const keyOf = (item: { ruleId: string; path: string }) =>
  `${item.ruleId}\0${item.path}`;

export function readExceptions(json: string): CodeScanningException[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('Malformed code-scanning exceptions JSON');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Code-scanning exceptions must be a JSON array');
  }
  const seen = new Set<string>();
  return parsed.map((entry: unknown) => {
    const ruleId = field(entry, 'ruleId');
    const path = field(entry, 'path');
    const count = field(entry, 'count');
    const reason = field(entry, 'reason');
    if (typeof ruleId !== 'string' || !/^(?:js|actions)\/\S+$/.test(ruleId)) {
      throw new Error(
        'Code-scanning exception ruleId must be a js/ or actions/ rule',
      );
    }
    if (typeof path !== 'string' || !/^[^*?[\\/][^*?[\\]*$/.test(path)) {
      throw new Error(
        'Code-scanning exception path must be repo-relative, with forward slashes and no globs',
      );
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
      throw new Error(
        'Code-scanning exception count must be a positive integer',
      );
    }
    if (typeof reason !== 'string' || reason.trim() === '') {
      throw new Error('Code-scanning exception reason must be non-empty');
    }
    const exception = { ruleId, path, count, reason };
    if (seen.has(keyOf(exception))) {
      throw new Error('Duplicate code-scanning exception');
    }
    seen.add(keyOf(exception));
    return exception;
  });
}

/** The CodeQL runs in a report. Throws unless the report proves that a scan ran and succeeded. */
function codeqlRuns(sarif: unknown): Record<string, unknown>[] {
  const runs = records(field(sarif, 'runs'));
  if (runs.length === 0) throw new Error('SARIF report has no runs');
  for (const run of runs) {
    if (field(field(run['tool'], 'driver'), 'name') !== 'CodeQL') {
      throw new Error('SARIF run is not from CodeQL');
    }
    if (!Array.isArray(run['results'])) {
      throw new Error('SARIF run has no results array');
    }
    if (
      records(run['invocations']).some((i) => i['executionSuccessful'] !== true)
    ) {
      throw new Error('SARIF run reports a failed scan');
    }
    if (rulesOf(run).size === 0) {
      throw new Error('SARIF run evaluated no rules');
    }
  }
  return runs;
}

/** Each rule the run evaluated, with its default level. CodeQL lists them by query pack, in `extensions`. */
function rulesOf(run: Record<string, unknown>): Map<string, unknown> {
  const tool = run['tool'];
  return new Map(
    [field(tool, 'driver'), ...records(field(tool, 'extensions'))]
      .flatMap((component) => records(field(component, 'rules')))
      .flatMap((rule) =>
        typeof rule['id'] === 'string'
          ? [[rule['id'], field(rule['defaultConfiguration'], 'level')]]
          : [],
      ),
  );
}

function findingOf(
  result: Record<string, unknown>,
  rules: Map<string, unknown>,
): Finding {
  const id = result['ruleId'] ?? field(result['rule'], 'id');
  const ruleId = typeof id === 'string' ? id : 'unknown-rule';
  const level = result['level'] ?? rules.get(ruleId);
  const location = records(result['locations'])[0]?.['physicalLocation'];
  const uri = field(field(location, 'artifactLocation'), 'uri');
  const line = field(field(location, 'region'), 'startLine');
  return {
    ruleId,
    path: typeof uri === 'string' ? decodeURIComponent(uri) : 'unknown-path',
    line: typeof line === 'number' ? line : 1,
    level: typeof level === 'string' ? level : 'warning',
  };
}

/** SARIF `suppressions` are ignored on purpose: only the exceptions file accepts a finding. */
export function judge(
  sarifs: unknown[],
  exceptions: CodeScanningException[],
): Verdict {
  const evaluated = new Set<string>();
  const groups = new Map<string, Finding[]>();
  for (const run of sarifs.flatMap(codeqlRuns)) {
    const rules = rulesOf(run);
    for (const id of rules.keys()) evaluated.add(id);
    for (const result of records(run['results'])) {
      const finding = findingOf(result, rules);
      if (finding.level === 'note' || finding.level === 'none') continue;
      const group = groups.get(keyOf(finding)) ?? [];
      group.push(finding);
      groups.set(keyOf(finding), group);
    }
  }
  const accepted = new Map(exceptions.map((e) => [keyOf(e), e.count]));
  return {
    blocking: [...groups].flatMap(([key, group]) =>
      group.length > (accepted.get(key) ?? 0) ? group : [],
    ),
    // The two CodeQL jobs share the exceptions file, so each judges only the rules it ran.
    stale: exceptions.filter(
      (e) =>
        evaluated.has(e.ruleId) &&
        (groups.get(keyOf(e))?.length ?? 0) < e.count,
    ),
  };
}

function main(args: string[]): number {
  const failOnStale = args[0] === '--fail-on-stale';
  const [exceptionsFile, ...sarifFiles] = failOnStale ? args.slice(1) : args;
  if (exceptionsFile === undefined || sarifFiles.length === 0) {
    console.error(
      'usage: node scripts/check-sarif.ts [--fail-on-stale] <exceptions> <sarif>...',
    );
    return 2;
  }
  let verdict: Verdict;
  try {
    const exceptions = readExceptions(readFileSync(exceptionsFile, 'utf8'));
    const sarifs = sarifFiles.map((file): unknown => {
      try {
        return JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        // A JSON.parse error quotes its input.
        throw new Error('Cannot read a SARIF report');
      }
    });
    verdict = judge(sarifs, exceptions);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Unknown error');
    return 2;
  }
  for (const { ruleId, path, line } of verdict.blocking) {
    console.log(`${ruleId} ${path}:${String(line)}`);
  }
  for (const { ruleId, path } of verdict.stale) {
    console.log(`stale exception: ${ruleId} ${path}`);
  }
  const failed =
    verdict.blocking.length > 0 || (failOnStale && verdict.stale.length > 0);
  return failed ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
