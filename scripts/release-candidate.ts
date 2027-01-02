// Read-only GitHub preflight. This evidence covers source eligibility and CI.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { inventory } from './infra-inventory.ts';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const id = z.int().positive();
const ci = [
  'typecheck',
  'lint',
  'test',
  'format',
  'action-pins',
  'migrations',
  'e2e',
  'infra',
  'image',
];
const scanning = [
  'codeql (javascript-typescript)',
  'codeql (actions)',
  'dependency-review',
];
const actionsApp = 15368;
const workflowRun = z.object({
  id,
  run_attempt: id,
  path: z.string(),
  head_sha: sha,
  head_branch: z.string(),
  event: z.string(),
  conclusion: z.string().nullable(),
});
const runList = z.object({ workflow_runs: z.array(workflowRun) });
const jobPages = z.array(
  z.object({
    jobs: z.array(
      z.object({
        name: z.string(),
        head_sha: sha,
        conclusion: z.string().nullable(),
      }),
    ),
  }),
);

type ReadGitHub = (
  endpoint: string,
  options?: { paginate?: true; filter?: string },
) => unknown;

function verifiedRun(
  read: ReadGitHub,
  repo: string,
  workflow: string,
  candidate: string,
  checks: string[],
) {
  const { workflow_runs: runs } = runList.parse(
    read(
      repo + '/actions/workflows/' + workflow + '/runs?head_sha=' + candidate,
    ),
  );
  const eligible = runs.filter(
    (run) =>
      run.path === '.github/workflows/' + workflow &&
      run.head_sha === candidate &&
      ((run.event === 'push' && run.head_branch === 'main') ||
        (run.event === 'merge_group' &&
          run.head_branch.startsWith('gh-readonly-queue/main/'))),
  );
  // Pick the newest run for each event. A newer failed attempt cannot be
  // replaced with an earlier success for the same event.
  const latest = new Map<string, (typeof eligible)[number]>();
  for (const run of eligible.sort((a, b) => b.id - a.id)) {
    if (!latest.has(run.event)) latest.set(run.event, run);
  }
  for (const run of latest.values()) {
    if (run.conclusion !== 'success') continue;
    const pages = jobPages.parse(
      read(
        repo +
          '/actions/runs/' +
          String(run.id) +
          '/jobs?filter=latest&per_page=100',
        { paginate: true },
      ),
    );
    const jobs = pages.flatMap((page) => page.jobs);
    if (
      checks.every((check) => {
        const matching = jobs.filter((job) => job.name === check);
        return (
          matching.length === 1 &&
          matching[0]?.head_sha === candidate &&
          matching[0].conclusion === 'success'
        );
      })
    ) {
      const current = workflowRun.parse(
        read(repo + '/actions/runs/' + String(run.id)),
      );
      if (
        current.id !== run.id ||
        current.run_attempt !== run.run_attempt ||
        current.path !== run.path ||
        current.head_sha !== run.head_sha ||
        current.event !== run.event ||
        current.head_branch !== run.head_branch ||
        current.conclusion !== 'success'
      )
        throw new Error('Release workflow evidence changed.');
      return { id: run.id, attempt: run.run_attempt };
    }
  }
  throw new Error('Missing exact-revision workflow evidence.');
}

export function checkReleaseCandidate(
  candidate: string,
  data: unknown,
  read: ReadGitHub,
) {
  sha.parse(candidate);
  const { github } = inventory.parse(data);
  const repo = 'repos/' + github.repository;
  const identity = z
    .object({ id, full_name: z.string(), owner: z.object({ id }) })
    .parse(read(repo));
  if (
    String(identity.id) !== github.repositoryId ||
    String(identity.owner.id) !== github.ownerId ||
    identity.full_name !== github.repository
  )
    throw new Error('Unexpected release repository.');

  const main = z
    .object({ object: z.object({ sha }) })
    .parse(read(repo + '/git/ref/heads/main')).object.sha;
  const comparison = z
    .object({
      status: z.enum(['ahead', 'identical']),
      behind_by: z.literal(0),
      merge_base_commit: z.object({ sha }),
    })
    .parse(
      read(repo + '/compare/' + candidate + '...' + main, {
        // Historical comparisons can include hundreds of file patches.
        filter:
          '{status,behind_by,merge_base_commit:{sha:.merge_base_commit.sha}}',
      }),
    );
  if (comparison.merge_base_commit.sha !== candidate)
    throw new Error('Candidate is outside main history.');

  const rules = z
    .array(
      z.object({
        type: z.string(),
        parameters: z
          .object({
            required_status_checks: z
              .array(
                z.object({ context: z.string(), integration_id: id.nullish() }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .parse(read(repo + '/rules/branches/main'));
  const required = rules
    .filter((rule) => rule.type === 'required_status_checks')
    .flatMap((rule) => rule.parameters?.required_status_checks ?? []);
  const expected = new Set([
    ...ci.filter((check) => check !== 'infra' && check !== 'image'),
    ...scanning,
    'license/cla',
  ]);
  for (const { context, integration_id } of required) {
    if (
      (context === 'infra' || context === 'image') &&
      integration_id === actionsApp
    )
      continue;
    if (
      !expected.delete(context) ||
      (context === 'license/cla'
        ? integration_id != null
        : integration_id !== actionsApp)
    )
      throw new Error('Release checks changed.');
  }
  if (expected.size !== 0) throw new Error('Release checks are incomplete.');

  const ciRun = verifiedRun(read, repo, 'ci.yml', candidate, ci);
  const scanRun = verifiedRun(
    read,
    repo,
    'code-scanning.yml',
    candidate,
    scanning,
  );
  const { sha: statusSha, statuses } = z
    .object({
      sha,
      statuses: z.array(z.object({ context: z.string(), state: z.string() })),
    })
    .parse(read(repo + '/commits/' + candidate + '/status'));
  if (
    statusSha !== candidate ||
    !statuses.some(
      ({ context, state }) => context === 'license/cla' && state === 'success',
    )
  )
    throw new Error('Candidate CLA status is unverified.');
  return { candidate, main, ciRun, scanRun };
}

if (import.meta.main) {
  try {
    const data: unknown = JSON.parse(
      readFileSync('infra/environments.json', 'utf8'),
    );
    const evidence = checkReleaseCandidate(
      process.argv[2] ?? '',
      data,
      (path, options) => {
        const args = ['api'];
        if (options?.paginate) args.push('--paginate', '--slurp');
        if (options?.filter) args.push('--jq', options.filter);
        args.push(path);
        return JSON.parse(
          execFileSync('gh', args, {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 30_000,
          }),
        ) as unknown;
      },
    );
    console.log(JSON.stringify(evidence));
  } catch {
    console.error('Release candidate preflight failed.');
    process.exitCode = 1;
  }
}
