// Offline comparison only. This neither authenticates a principal nor grants
// access. The caller supplies independently verified effective permissions.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { deploymentInventory, stagingInventory } from './infra-inventory.ts';

const positive = z.string().regex(/^[1-9][0-9]*$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const binding = z.strictObject({
  root: z.enum(['staging', 'production', 'cloudflare']),
  commit: sha,
  run: positive,
  attempt: z.literal('1'),
  plan: positive,
  report: positive,
  receipt: positive,
});

const job = {
  root: binding.shape.root,
  run: positive,
  attempt: binding.shape.attempt,
  repositoryId: positive,
  ownerId: positive,
  ref: z.literal('refs/heads/main'),
  workflowRef: z.string(),
  event: z.enum(['push', 'workflow_dispatch']),
  environment: z.string(),
  provider: z.string(),
  account: z.string(),
};
const observation = z.strictObject({
  main: sha,
  saved: binding,
  includesInherited: z.literal(true),
  r2Admin: z.literal(false),
  actor: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('plan'), ...job }),
    z.strictObject({
      kind: z.literal('review'),
      authenticated: z.literal(true),
      via: z.enum(['browser', 'cli']),
      authorized: binding,
    }),
    z.strictObject({
      kind: z.literal('apply'),
      ...job,
      approved: binding,
      review: z.enum(['operator', 'empty']),
    }),
  ]),
  // The exact effective operations on saved plans. Never include credentials
  // or plan contents. A create must have the absence precondition.
  operations: z
    .array(
      z.strictObject({
        bucket: z.string(),
        object: z.string(),
        action: z.enum(['get', 'create']),
        ifGenerationMatch: z.string(),
      }),
    )
    .max(6),
});

/** Compare the full saved-plan scope for one identity and reviewed run.
 * State permissions and lock operations are independently tested in bootstrap. */
export function matchesPlanScope(inventory: unknown, input: unknown): boolean {
  const check = observation.safeParse(input);
  if (!check.success) return false;
  const { saved, actor, main, operations } = check.data;
  const parsed = (
    saved.root === 'staging' ? stagingInventory : deploymentInventory
  ).safeParse(inventory);
  if (!parsed.success) return false;
  if (saved.commit !== main) return false;
  const environment = saved.root === 'staging' ? 'staging' : 'production';
  const project = parsed.data[environment];
  const { github } = parsed.data;
  if (!('wifProvider' in project)) return false;
  if (actor.kind === 'review') {
    if (!isDeepStrictEqual(saved, actor.authorized)) return false;
  } else {
    if (
      actor.root !== saved.root ||
      actor.run !== saved.run ||
      actor.repositoryId !== github.repositoryId ||
      actor.ownerId !== github.ownerId ||
      actor.workflowRef !==
        github.repository +
          '/.github/workflows/infra-apply.yml@refs/heads/main' ||
      actor.provider !== project.wifProvider
    )
      return false;
    if (actor.kind === 'plan') {
      if (
        actor.environment !== 'infra-plan-' + environment ||
        actor.account !== project.tofuPlanServiceAccount
      )
        return false;
    } else if (
      actor.environment !== 'infra-' + environment ||
      actor.account !== project.tofuServiceAccount ||
      !isDeepStrictEqual(saved, actor.approved) ||
      (actor.review === 'empty' && environment !== 'staging')
    )
      return false;
  }

  const bucket = project.projectId + '-tfplans';
  const stem = [saved.root, saved.commit, saved.run, saved.attempt].join('-');
  const expected = new Map([
    [stem + '.txt', saved.report],
    [stem + '.receipt', saved.receipt],
  ]);
  if (actor.kind !== 'review') expected.set(stem + '.tfplan', saved.plan);
  const creates = new Set(actor.kind === 'plan' ? expected.keys() : []);
  for (const operation of operations) {
    if (operation.bucket !== bucket) return false;
    const { object, ifGenerationMatch } = operation;
    if (operation.action === 'create') {
      if (ifGenerationMatch !== '0' || !creates.delete(object)) return false;
    } else if (
      expected.get(object) !== ifGenerationMatch ||
      !expected.delete(object)
    )
      return false;
  }
  return expected.size === 0 && creates.size === 0;
}
