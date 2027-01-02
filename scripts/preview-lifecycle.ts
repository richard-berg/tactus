// Offline planner. A trusted controller supplies a fresh GitHub snapshot, build
// verification and admission independently. No PR code or request bodies here.
import { z } from 'zod';
import { type Clock, Temporal } from '../packages/clock/src/index.ts';
import { inventory } from './infra-inventory.ts';

const instant = z.instanceof(Temporal.Instant);
const sha = z
  .string()
  .regex(/^[0-9a-f]{40}$/)
  .refine((s) => s !== '0'.repeat(40));
const key = z.strictObject({
  repositoryId: inventory.shape.github.shape.repositoryId,
  pr: z.int().positive().max(999_999_999),
});
const revision = key.extend({ head: sha });
const image = revision.extend({
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});
const observation = z.discriminatedUnion('state', [
  key.extend({ state: z.literal('closed') }),
  revision.extend({
    state: z.literal('open'),
    headRepositoryId: z.string().nullable(),
    paths: z.array(z.string().min(1)).min(1),
    readyAt: instant,
    idleAt: instant,
  }),
]);
const admission = image.extend({
  privateGateway: z.literal(true),
  capacityReserved: z.literal(true),
  databaseIsolated: z.literal(true),
  expiresAt: instant,
});
const sameRevision = (
  a: z.infer<typeof revision>,
  b: z.infer<typeof revision>,
) => a.pr === b.pr && a.head === b.head && a.repositoryId === b.repositoryId;

function userFacing(path: string) {
  if (
    path === 'packages/ui-tokens/tokens.css' ||
    path === 'apps/web/index.html'
  )
    return true;
  return (
    /^(?:apps\/(?:api|web)\/(?:src|public)|packages\/(?:api-client|domain|notify|ui-tokens)\/src)\//.test(
      path,
    ) && !/\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/.test(path)
  );
}

/**
 * Run under a per-PR lock and recheck before each effect. A trusted scheduling
 * policy provides the quiet period and inactivity deadline. Repeated builds
 * of the same revision are distinguished by immutable digest.
 */
export function planPreview(
  clock: Clock,
  snapshot: unknown,
  evidence: {
    authorizedRequest?: unknown;
    verifiedBuild?: unknown;
    admission?: unknown;
    active?: unknown;
    accessRevoked?: unknown;
  } = {},
) {
  const read = observation.safeParse(snapshot);
  if (!read.success) return { action: 'block' } as const;
  const pr = read.data;
  const target = 'pr-' + String(pr.pr);
  if (pr.state === 'closed') {
    const revoked = key.safeParse(evidence.accessRevoked);
    if (!revoked.success || revoked.data.pr !== pr.pr)
      return { action: 'revoke', target } as const;
    return { action: 'cleanup', target } as const;
  }
  if (pr.headRepositoryId !== pr.repositoryId)
    return { action: 'block' } as const;
  const now = clock.now();
  if (Temporal.Instant.compare(now, pr.idleAt) >= 0)
    return { action: 'suspend', target } as const;
  const request = revision.safeParse(evidence.authorizedRequest);
  if (
    !pr.paths.some(userFacing) &&
    !(request.success && sameRevision(request.data, pr))
  )
    return { action: 'skip' } as const;
  if (Temporal.Instant.compare(now, pr.readyAt) < 0)
    return { action: 'wait', target, until: pr.readyAt } as const;
  const build = image.safeParse(evidence.verifiedBuild);
  const grant = admission.safeParse(evidence.admission);
  if (
    !build.success ||
    !sameRevision(pr, build.data) ||
    !grant.success ||
    !sameRevision(pr, grant.data) ||
    grant.data.digest !== build.data.digest ||
    Temporal.Instant.compare(now, grant.data.expiresAt) >= 0
  )
    return { action: 'block' } as const;
  const active = image.safeParse(evidence.active);
  if (
    active.success &&
    sameRevision(pr, active.data) &&
    active.data.digest === build.data.digest
  )
    return { action: 'keep', target } as const;
  return {
    action: 'prepare',
    target,
    head: pr.head,
    digest: build.data.digest,
    database: target,
    seed: 'catalog',
    mail: 'capture',
    minInstances: 0,
  } as const;
}
