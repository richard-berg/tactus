// The parts of the image's vulnerability policy that .grype.yaml can't express (ADR-021, #24): the `deb`
// wont-fix rule never covers a Critical finding (Grype silently drops a `severity` key in an ignore rule),
// and a reviewed exception ends after its review-by date. Uses Node built-ins only, so it needs no install.
// Usage: node scripts/grype-policy.ts --scan grype.json --config .grype.yaml --today YYYY-MM-DD
import { readFileSync } from 'node:fs';
import {
  field,
  ignoredAsDebWontFix,
  isDebWontFixRule,
  isRecord,
  option,
  records,
} from './grype-vex.ts';

/** Critical findings that only the `deb` wont-fix rule ignored, as `<id> <package>`. */
export function ignoredCriticals(report: unknown): string[] {
  if (!isRecord(report) || !Array.isArray(report['matches']))
    throw new Error('Grype report must be a JSON object with matches');
  return records(report['ignoredMatches'])
    .filter(
      (match) =>
        ignoredAsDebWontFix(match) &&
        records(match['appliedIgnoreRules']).every(isDebWontFixRule) &&
        String(
          field(field(match, 'vulnerability'), 'severity'),
        ).toLowerCase() === 'critical',
    )
    .map(
      (match) =>
        `${String(field(field(match, 'vulnerability'), 'id'))} ${String(field(field(match, 'artifact'), 'name'))}`,
    );
}

/** The `review-by` dates in a Grype config that are before `today`. The day itself still counts. */
export function expiredReviews(yaml: string, today: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today))
    throw new Error('Today must be YYYY-MM-DD');
  return [...yaml.matchAll(/^\s*# review-by: (\d{4}-\d{2}-\d{2})\s*$/gm)]
    .map((match) => match[1] ?? '')
    .filter((date) => date < today);
}

function main(args: string[]): number {
  try {
    const config = readFileSync(option(args, '--config'), 'utf8');
    const expired = expiredReviews(config, option(args, '--today'));
    const report: unknown = JSON.parse(
      readFileSync(option(args, '--scan'), 'utf8'),
    );
    const criticals = ignoredCriticals(report);
    for (const finding of criticals)
      console.error(`Critical, so the deb rule doesn't cover it: ${finding}`);
    for (const date of expired)
      console.error(`A .grype.yaml exception is past its review-by: ${date}`);
    return criticals.length + expired.length > 0 ? 1 : 0;
  } catch {
    // A JSON.parse error quotes its input.
    console.error('Cannot check the Grype report and config');
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
