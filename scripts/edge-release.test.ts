import { createHash } from 'node:crypto';
import { test, expect } from 'vitest';
import { staticHeaders } from '../apps/web/security-headers.ts';
import { verifyEdgeRelease } from './edge-release.ts';

const hash = (data: Uint8Array | string) =>
  'sha256:' + createHash('sha256').update(data).digest('hex');
const worker = Buffer.from('synthetic reviewed worker');
const files = [
  { name: '_headers', bytes: Buffer.from(staticHeaders()) },
  { name: 'assets/style-a.css', bytes: Buffer.from('body{}') },
  { name: 'assets/web-a.js', bytes: Buffer.from('void 0') },
  { name: 'index.html', bytes: Buffer.from('<main></main>') },
];
const target = {
  github: {
    repository: 'tactus-project/tactus',
    repositoryId: '1413816771',
    ownerId: '374112408',
  },
  runId: '101',
  attempt: '1',
  workflow: 'a'.repeat(40),
  release: 'b'.repeat(40),
  image: hash('image'),
  environment: 'staging',
};
function evidence(entries: typeof files) {
  const assets = entries.map(({ name, bytes }) => ({
    name,
    digest: hash(bytes),
  }));
  const receipt = { ...target, worker: hash(worker), assets };
  const seen = {
    ...target,
    worker: receipt.worker,
    assetsDigest: hash(JSON.stringify(assets)),
    directStatus: 403,
    proxyStatus: 200,
    edgeAuthReplaced: true,
    clientIpReplaced: true,
    spaFallback: true,
  };
  return { receipt, seen };
}
const { receipt, seen } = evidence(files);
test('a tagged older source is distinct from the trusted workflow and verified together with the origin lock', () => {
  expect(
    verifyEdgeRelease(target, receipt, worker, files.toReversed(), seen),
  ).toEqual({
    status: 'matched',
    ...target,
    worker: receipt.worker,
    assetsDigest: seen.assetsDigest,
  });
});
test('refuse evidence from another workflow, source, attempt, environment or image', () => {
  for (const patch of [
    { github: { ...target.github, repositoryId: '1' } },
    { workflow: target.release },
    { release: target.workflow },
    { environment: 'production' },
    { attempt: '2' },
    { runId: '9' },
    { image: hash('other') },
  ]) {
    expect(
      verifyEdgeRelease(target, { ...receipt, ...patch }, worker, files, seen)
        .status,
    ).toBe('blocked');
    expect(
      verifyEdgeRelease(target, receipt, worker, files, { ...seen, ...patch })
        .status,
    ).toBe('blocked');
  }
});
test('reject changed worker and site bytes, incomplete probes and stale observations', () => {
  expect(
    verifyEdgeRelease(target, receipt, Buffer.from('other'), files, seen)
      .status,
  ).toBe('blocked');
  for (const changed of [
    files.slice(1),
    files.map((f) => ({ ...f, bytes: Buffer.from('different') })),
    [...files, ...files],
  ])
    expect(
      verifyEdgeRelease(target, receipt, worker, changed, seen).status,
    ).toBe('blocked');
  for (const patch of [
    { worker: hash('stale') },
    { assetsDigest: hash('stale') },
    { directStatus: 200 },
    { proxyStatus: 302 },
    { edgeAuthReplaced: false },
    { clientIpReplaced: false },
    { spaFallback: false },
    { diagnostics: 'synthetic-canary' },
  ])
    expect(
      verifyEdgeRelease(target, receipt, worker, files, { ...seen, ...patch }),
    ).toEqual({ status: 'blocked' });
});
test('even a matching manifest cannot publish maps, duplicate entries or weakened headers', () => {
  for (const name of [
    'assets/web.js.map',
    '_redirects',
    '../index.html',
    'assets/style-a.css',
    'assets/secret.txt',
  ]) {
    const entries = [
      ...files,
      { name, bytes: Buffer.from('synthetic-canary') },
    ].sort((a, b) => (a.name < b.name ? -1 : 1));
    const { receipt, seen } = evidence(entries);
    expect(verifyEdgeRelease(target, receipt, worker, entries, seen)).toEqual({
      status: 'blocked',
    });
  }
  const changed = files.map((f) =>
    f.name === '_headers' ? { ...f, bytes: Buffer.from('/*') } : f,
  );
  const bad = evidence(changed);
  expect(
    verifyEdgeRelease(target, bad.receipt, worker, changed, bad.seen).status,
  ).toBe('blocked');
});
