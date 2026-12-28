// Global setup: the real API composition root, and `vite preview` in front of it. Returns teardown.
// The API is spawned, not imported, so apps/web doesn't depend on another app.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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

/** Give the real API a migrated, disposable cluster and only the app role. */
async function startDatabase() {
  const secret = () => randomBytes(32).toString('hex');
  const password = secret();
  const id = execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '-d',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-p',
      '127.0.0.1::5432',
      '-e',
      'POSTGRES_PASSWORD',
      'postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73',
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: password }, encoding: 'utf8' },
  ).trim();
  if (!/^[a-f0-9]{64}$/u.test(id)) throw new Error('Invalid test container id');
  const stop = () =>
    execFileSync('docker', ['stop', '-t', '2', id], { stdio: 'ignore' });
  try {
    const address = execFileSync('docker', ['port', id, '5432/tcp'], {
      encoding: 'utf8',
    }).trim();
    if (!/^127\.0\.0\.1:\d+$/u.test(address))
      throw new Error('Unexpected test database address');
    for (let attempt = 0; ; attempt += 1) {
      try {
        execFileSync(
          'docker',
          ['exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
          { stdio: 'ignore' },
        );
        break;
      } catch (error) {
        if (attempt >= 240) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    const role = (name: string) =>
      `postgresql://tactus_${name}:${secret()}@${address}/e2e`;
    const url = role('app');
    const migrator = role('migrator');
    const run = (file: string, settings: Record<string, string>) =>
      execFileSync(process.execPath, ['--conditions=@tactus/source', file], {
        cwd: WEB,
        env: { ...process.env, ...settings },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
    run('../api/src/bin/db-bootstrap.ts', {
      DATABASE_URL: `postgresql://postgres:${password}@${address}/postgres`,
      TACTUS_APP_DATABASE_URL: url,
      TACTUS_MIGRATOR_DATABASE_URL: migrator,
      TACTUS_WORKER_DATABASE_URL: role('worker'),
    });
    run('../../packages/db/src/bin/migrate.ts', { DATABASE_URL: migrator });
    return { url, stop };
  } catch (error) {
    stop();
    throw error;
  }
}

export default async function globalSetup() {
  const db = await startDatabase();
  try {
    const close = await startStack(db.url);
    return async () => {
      try {
        await close();
      } finally {
        db.stop();
      }
    };
  } catch (error) {
    db.stop();
    throw error;
  }
}

async function startStack(databaseUrl: string) {
  mkdirSync(join(WEB, 'test-results'), { recursive: true });
  const port = await freePort();
  const apiOrigin = `http://127.0.0.1:${String(port)}`;
  const api = spawn(
    process.execPath,
    ['--conditions=@tactus/source', '../api/src/main.ts'],
    {
      cwd: WEB,
      env: {
        PORT: String(port),
        DATABASE_URL: databaseUrl,
        TACTUS_APP_ORIGIN: 'https://app.example.test',
        TACTUS_AUTH_SECRET: randomBytes(32).toString('hex'),
        TACTUS_AUTH_MAIL_FROM: 'Tactus <login@mail.example.test>',
        TACTUS_MAIL_PROVIDER: 'smtp',
        TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
        TACTUS_SMTP_HOST: 'localhost',
        TACTUS_SMTP_PORT: '1025',
        TACTUS_SMTP_SECURITY: 'none',
        TACTUS_SMTP_ALLOW_INSECURE: 'true',
      },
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
