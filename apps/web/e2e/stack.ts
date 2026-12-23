// Global setup: the real API composition root, and `vite preview` in front of it. Returns teardown.
// The API is spawned, not imported, so apps/web doesn't depend on another app.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, openSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { E2E_CSP } from './csp.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
/** A second build with en-XA, so every other test exercises the bundle production gets. */
const PSEUDO_DIST = 'node_modules/.tactus-pseudo-dist';

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  if (address === null || typeof address === 'string') {
    throw new Error('no free port');
  }
  return address.port;
}

async function waitForHealth(origin: string, alive: () => boolean) {
  for (let attempt = 0; attempt < 150 && alive(); attempt += 1) {
    try {
      if ((await fetch(`${origin}/api/v1/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the API didn’t start; see test-results/api.log');
}

async function serve(outDir: string) {
  const port = await freePort();
  const server = await preview({
    root: WEB,
    build: { outDir },
    preview: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      headers: { 'Content-Security-Policy': E2E_CSP },
    },
  });
  return { server, url: `http://127.0.0.1:${String(port)}` };
}

export default async function globalSetup() {
  mkdirSync(join(WEB, 'test-results'), { recursive: true });
  const port = await freePort();
  const apiOrigin = `http://127.0.0.1:${String(port)}`;
  const api = spawn(
    process.execPath,
    ['--conditions=@tactus/source', '../api/src/main.ts'],
    {
      cwd: WEB,
      env: { ...process.env, PORT: String(port) },
      stdio: [
        'ignore',
        openSync(join(WEB, 'test-results/api.log'), 'w'),
        'inherit',
      ],
    },
  );
  const stopApi = async () => {
    if (api.exitCode !== null || api.signalCode !== null) return;
    api.kill('SIGTERM');
    await once(api, 'exit');
  };

  try {
    await waitForHealth(apiOrigin, () => api.exitCode === null);

    const vite = createRequire(import.meta.url).resolve('vite/package.json');
    execFileSync(
      process.execPath,
      [join(dirname(vite), 'bin/vite.js'), 'build', '--outDir', PSEUDO_DIST],
      {
        cwd: WEB,
        env: { ...process.env, VITE_TACTUS_PSEUDO_LOCALE: 'true' },
        stdio: ['ignore', 'ignore', 'inherit'],
      },
    );

    process.env['TACTUS_API_ORIGIN'] = apiOrigin;
    const app = await serve('dist');
    const pseudo = await serve(PSEUDO_DIST);
    process.env['TACTUS_E2E_URL'] = app.url;
    process.env['TACTUS_E2E_PSEUDO_URL'] = pseudo.url;

    return async () => {
      await app.server.close();
      await pseudo.server.close();
      await stopApi();
    };
  } catch (error) {
    await stopApi();
    throw error;
  }
}
