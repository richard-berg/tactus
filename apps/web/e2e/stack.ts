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
import { startMailpit, startTestStack } from '@tactus/test-db/stack';
import { seed } from './seed.ts';
import { preview } from 'vite';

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

async function serve(outDir: string, port: number) {
  const server = await preview({
    root: WEB,
    build: { outDir },
    preview: {
      host: '127.0.0.1',
      port,
      strictPort: true,
    },
  });
  // WebAuthn needs a relying-party hostname, even on loopback.
  return { server, url: `http://localhost:${String(port)}` };
}

export default async function globalSetup() {
  const db = await startTestStack();
  try {
    await seed(db.migratorUrl, db.appUrl);
    const mail = await startMailpit();
    try {
      process.env['TACTUS_E2E_MAILPIT'] = mail.apiOrigin;
      const close = await startStack(db.appUrl, mail);
      // Only the serial Playwright workers use this disposable stack's URL.
      // Assign after starting both APIs and Vite previews, overriding any ambient value.
      process.env['TACTUS_E2E_BUCKET_DB'] = db.migratorUrl;
      return async () => {
        try {
          delete process.env['TACTUS_E2E_BUCKET_DB'];
          await close();
        } finally {
          await Promise.all([mail.stop(), db.stop()]);
        }
      };
    } catch (error) {
      await mail.stop();
      throw error;
    }
  } catch (error) {
    await db.stop();
    throw error;
  }
}

async function startStack(
  databaseUrl: string,
  mail: Awaited<ReturnType<typeof startMailpit>>,
) {
  mkdirSync(join(WEB, 'test-results'), { recursive: true });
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

  // Each preview has a distinct origin. Give it a matching API so both builds
  // exercise real same-origin checks and can read the same signed session.
  const secret = randomBytes(32).toString('hex');
  const app = await startSite('dist', databaseUrl, mail, secret);
  try {
    const pseudo = await startSite(PSEUDO_DIST, databaseUrl, mail, secret);
    process.env['TACTUS_E2E_URL'] = app.url;
    process.env['TACTUS_E2E_PSEUDO_URL'] = pseudo.url;
    return async () => {
      await Promise.all([app.close(), pseudo.close()]);
    };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function startSite(
  outDir: string,
  databaseUrl: string,
  mail: Awaited<ReturnType<typeof startMailpit>>,
  secret: string,
) {
  const port = await freePort();
  const apiOrigin = `http://127.0.0.1:${String(port)}`;
  const previewPort = await freePort();
  const api = spawn(
    process.execPath,
    ['--conditions=@tactus/source', '../api/src/main.ts'],
    {
      cwd: WEB,
      env: {
        PORT: String(port),
        DATABASE_URL: databaseUrl,
        TACTUS_APP_ORIGIN: `http://localhost:${String(previewPort)}`,
        TACTUS_AUTH_SECRET: secret,
        TACTUS_AUTH_MAIL_FROM: 'Tactus <login@mail.example.test>',
        TACTUS_MAIL_PROVIDER: 'smtp',
        TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
        TACTUS_NOTIFY_MAIL_DOMAIN: 'mail.example.test',
        TACTUS_SMTP_HOST: mail.host,
        TACTUS_SMTP_PORT: String(mail.smtpPort),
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

    process.env['TACTUS_API_ORIGIN'] = apiOrigin;
    const { server, url } = await serve(outDir, previewPort);
    return {
      url,
      async close() {
        await Promise.all([server.close(), stopApi()]);
      },
    };
  } catch (error) {
    await stopApi();
    throw error;
  }
}
