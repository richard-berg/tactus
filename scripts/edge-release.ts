// #148. Compare a private build with authenticated evidence. Never execute
// candidate code, follow paths supplied by an archive or receive credentials.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { staticHeaders } from '../apps/web/security-headers.ts';
import { inventory } from './infra-inventory.ts';

const sha = z
  .string()
  .regex(/^[a-f0-9]{40}$/)
  .refine((v) => v !== '0'.repeat(40));
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const positive = z.string().regex(/^[1-9]\d*$/);
const target = z.strictObject({
  github: inventory.shape.github,
  workflow: sha,
  release: sha,
  runId: positive,
  attempt: positive,
  environment: z.enum(['staging', 'production']),
  image: digest,
});
const asset = z
  .string()
  .regex(/^(?:index\.html|_headers|assets\/[A-Za-z0-9_-]+\.(?:css|js))$/);
const proof = target.extend({
  worker: digest,
  assets: z.array(z.strictObject({ name: asset, digest })).nonempty(),
});
const observation = target.extend({
  worker: digest,
  assetsDigest: digest,
  directStatus: z.literal(403),
  proxyStatus: z.literal(200),
  edgeAuthReplaced: z.literal(true),
  clientIpReplaced: z.literal(true),
  spaFallback: z.literal(true),
});
function hash(bytes: Uint8Array | string) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}
function matches(a: z.infer<typeof target>, b: z.infer<typeof target>) {
  return (
    a.workflow === b.workflow &&
    a.release === b.release &&
    a.runId === b.runId &&
    a.attempt === b.attempt &&
    a.environment === b.environment &&
    a.image === b.image
  );
}
const blocked = { status: 'blocked' } as const;

/**
 * The trusted main controller supplies the already authorized #45 target,
 * independently verified build receipt and post-lock probe observations.
 * Input files are bounded regular-file bytes from an isolated reader.
 */
export function verifyEdgeRelease(
  authorized: unknown,
  receipt: unknown,
  worker: Uint8Array,
  files: readonly { name: string; bytes: Uint8Array }[],
  probes: unknown,
) {
  try {
    const expected = target.parse(authorized);
    const record = proof.parse(receipt);
    const seen = observation.parse(probes);
    if (
      !matches(expected, record) ||
      !matches(expected, seen) ||
      worker.byteLength === 0 ||
      hash(worker) !== record.worker ||
      seen.worker !== record.worker ||
      files.length !== record.assets.length
    )
      return blocked;
    const actual = new Map<string, string>();
    for (const file of files) {
      const name = asset.parse(file.name);
      if (actual.has(name) || file.bytes.byteLength === 0) return blocked;
      actual.set(name, hash(file.bytes));
    }
    if (
      !actual.has('index.html') ||
      actual.get('_headers') !== hash(staticHeaders()) ||
      !files.some((f) => f.name.endsWith('.js')) ||
      !files.some((f) => f.name.endsWith('.css'))
    )
      return blocked;
    // The receipt has canonical bytewise path order. Reject duplicates instead
    // of collapsing them into an object during JSON decoding.
    let previous = '';
    for (const file of record.assets) {
      if (file.name <= previous || actual.get(file.name) !== file.digest)
        return blocked;
      previous = file.name;
    }
    const assetsDigest = hash(JSON.stringify(record.assets));
    if (seen.assetsDigest !== assetsDigest) return blocked;
    return {
      status: 'matched',
      ...expected,
      worker: record.worker,
      assetsDigest,
    } as const;
  } catch {
    return blocked;
  }
}
