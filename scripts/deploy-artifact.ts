// The app-image layout is owned by .github/actions/build-image. Read the
// archive in place, never extracting an artifact into the checkout.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { inventory } from './infra-inventory.ts';

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const descriptor = z.object({ digest, size: z.int().positive() });
const manifestType = z.literal('application/vnd.oci.image.manifest.v1+json');

function sha256(bytes: Buffer) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

async function archiveDigest(path: string) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) {
    if (!Buffer.isBuffer(bytes)) throw new Error('Expected archive bytes.');
    hash.update(bytes);
  }
  return 'sha256:' + hash.digest('hex');
}

export async function checkArtifact(
  directory: string,
  expectedDigest: string | undefined,
  repository: string,
  sha: string,
) {
  const archive = join(directory, 'app.oci.tar');
  const text = join(directory, 'digest.txt');
  const sbom = join(directory, 'sbom.spdx.json');
  if (
    !lstatSync(directory).isDirectory() ||
    ![archive, text, sbom].every((file) => lstatSync(file).isFile())
  )
    throw new Error('Invalid image artifact.');
  const recorded = readFileSync(text, 'utf8');
  const manifestDigest = digest.parse(expectedDigest ?? recorded.slice(0, -1));
  if (recorded !== manifestDigest + '\n')
    throw new Error('Invalid image digest file.');

  function member(name: string) {
    return execFileSync('tar', ['--force-local', '-xOf', archive, name], {
      // No runner secrets or ambient TAR_OPTIONS in the child.
      env: { PATH: process.env.PATH },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  }

  function blob(ref: z.infer<typeof descriptor>): unknown {
    const bytes = member('blobs/sha256/' + ref.digest.slice('sha256:'.length));
    if (bytes.length !== ref.size || sha256(bytes) !== ref.digest)
      throw new Error('OCI descriptor mismatch.');
    return JSON.parse(bytes.toString('utf8'));
  }

  const index = z
    .object({
      schemaVersion: z.literal(2),
      manifests: z.tuple([descriptor.extend({ mediaType: manifestType })]),
    })
    .parse(JSON.parse(member('index.json').toString('utf8')));
  const [manifest] = index.manifests;
  if (manifest.digest !== manifestDigest)
    throw new Error('Unexpected image digest.');
  const image = z
    .object({
      schemaVersion: z.literal(2),
      mediaType: manifestType,
      config: descriptor.extend({
        mediaType: z.literal('application/vnd.oci.image.config.v1+json'),
      }),
      layers: z.array(descriptor).nonempty(),
    })
    .parse(blob(manifest));
  z.object({
    config: z.object({
      Labels: z.object({
        'org.opencontainers.image.source': z.literal(
          'https://github.com/' + repository,
        ),
        'org.opencontainers.image.revision': z.literal(sha),
      }),
    }),
  }).parse(blob(image.config));

  const document = readFileSync(sbom);
  z.object({
    SPDXID: z.literal('SPDXRef-DOCUMENT'),
    spdxVersion: z.string().regex(/^SPDX-2\.[23]$/),
  }).parse(JSON.parse(document.toString('utf8')));

  // The manifest digest is the deployment identity. Also bind every byte
  // of the archive and the SBOM to the build job's independent output.
  return {
    digest: manifest.digest,
    archive: await archiveDigest(archive),
    sbom: sha256(document),
  };
}

if (import.meta.main) {
  try {
    const [directory, candidate] = z
      .tuple([z.string().min(1), z.string().regex(/^[0-9a-f]{40}$/)])
      .parse(process.argv.slice(2));
    const { github } = inventory.parse(
      JSON.parse(readFileSync('infra/environments.json', 'utf8')),
    );
    console.log(
      JSON.stringify(
        await checkArtifact(directory, undefined, github.repository, candidate),
      ),
    );
  } catch {
    console.error('Image artifact preflight failed.');
    process.exitCode = 1;
  }
}
