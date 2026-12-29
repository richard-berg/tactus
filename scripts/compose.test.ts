import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { composeEnvTemplate } from './compose-env.ts';

function source(file: string): string {
  return readFileSync(
    new URL(`../deploy/compose/${file}`, import.meta.url),
    'utf8',
  );
}

test('the template covers each Compose interpolation once, plus the reserved adapter settings', () => {
  const expected = new Set([
    'TACTUS_SECRET_STORE',
    'TACTUS_SECRETS_DIR',
    'TACTUS_SECRETS_KEY',
    'TACTUS_S3_ENDPOINT',
    'TACTUS_S3_REGION',
    'TACTUS_S3_MEDIA_BUCKET',
    'TACTUS_S3_IMPORTS_BUCKET',
  ]);
  for (const file of ['compose.yaml', 'compose.dev.yaml']) {
    for (const match of source(file).matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) {
      const name = match[1];
      if (name === undefined) throw new Error('Missing interpolation name');
      expected.add(name);
    }
  }
  expect(source('.env.example')).toEqual(composeEnvTemplate());
  const lines = source('.env.example').trimEnd().split('\n');
  expect(lines.toSorted()).toEqual(
    [...expected].map((name) => `${name}=`).sort(),
  );
});

function checkMapping(
  value: unknown,
): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a YAML mapping');
  }
}

function services(file: string) {
  const compose: unknown = parse(source(file), { merge: true });
  checkMapping(compose);
  checkMapping(compose.services);
  return compose.services;
}

test('only the locally built app skips digest pinning and Postgres matches the harness', () => {
  const core = services('compose.yaml');
  const dev = services('compose.dev.yaml');
  const harness = readFileSync(
    new URL('../packages/test-db/src/global-setup.ts', import.meta.url),
    'utf8',
  );
  const postgres = /POSTGRES_IMAGE\s*=\s*'([^']+)'/.exec(harness)?.[1];
  expect(postgres).toBeDefined();
  expect(core.postgres).toMatchObject({ image: postgres });
  for (const [name, service] of [
    ...Object.entries(core),
    ...Object.entries(dev),
  ]) {
    checkMapping(service);
    if (
      service.image === undefined &&
      (service === dev.worker || service === dev.api)
    )
      continue;
    if (['api', 'worker', 'db-bootstrap', 'db-migrate'].includes(name))
      expect(service.image).toBe('tactus-app:local');
    else expect(service.image).toMatch(/@sha256:[0-9a-f]{64}$/);
  }
});

test.each(['api', 'worker', 'db-bootstrap', 'db-migrate'])(
  '%s runs with restricted privileges',
  (name) => {
    expect(services('compose.yaml')[name]).toMatchObject({
      user: '65532:65532',
      read_only: true,
      tmpfs: ['/tmp'],
      cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'],
    });
  },
);

test.each(['compose.yaml', 'compose.dev.yaml'])(
  '%s publishes only loopback ports and has no literal credentials',
  (file) => {
    const published: Record<string, unknown> = {};
    for (const [name, service] of Object.entries(services(file))) {
      checkMapping(service);
      if (service.ports !== undefined) published[name] = service.ports;
      const env = service.environment ?? {};
      checkMapping(env);
      for (const [key, value] of Object.entries(env)) {
        if (/PASSWORD|SECRET|TOKEN|ACCESS_KEY|DATABASE_URL/.test(key)) {
          if (key === 'TACTUS_SMTP_PASSWORD' && value === '') continue;
          expect(value).toMatch(
            /^(?:postgresql:\/\/\w+:)?\$\{TACTUS_[A-Z0-9_]+:(?:\?required|-)\}(?:@postgres:5432\/\w+)?$/,
          );
        }
      }
    }
    expect(published).toEqual(
      file === 'compose.yaml'
        ? { caddy: ['127.0.0.1:${TACTUS_HTTP_PORT:-8080}:80'] }
        : { mailpit: ['127.0.0.1:8025:8025'] },
    );
  },
);

function environments(files: string[]) {
  const resolved: Record<string, Record<string, string>> = {};
  for (const file of files) {
    for (const [name, service] of Object.entries(services(file))) {
      checkMapping(service);
      const inputs = service.environment ?? {};
      checkMapping(inputs);
      const env = (resolved[name] ??= {});
      for (const [key, value] of Object.entries(inputs)) {
        if (typeof value !== 'string')
          throw new Error('Expected a string environment value');
        // Supply every input, including upstream SMTP credentials in dev.
        env[key] = value.replace(/\$\{([A-Z0-9_]+)[^}]*\}/g, 'synthetic-$1');
      }
    }
  }
  return resolved;
}

test.each(['core', 'dev'])(
  '%s gives only the API the auth secret and keeps both worker URLs',
  (mode) => {
    const dev = mode === 'dev';
    const services = environments(
      dev ? ['compose.yaml', 'compose.dev.yaml'] : ['compose.yaml'],
    );
    const auth = 'synthetic-TACTUS_AUTH_SECRET';
    expect(services.api).toHaveProperty('TACTUS_AUTH_SECRET', auth);
    for (const [name, env] of Object.entries(services)) {
      if (name !== 'api') {
        expect(env).not.toHaveProperty('TACTUS_AUTH_SECRET');
        expect(Object.values(env).join('\n')).not.toContain(auth);
      }
    }
    expect(services.worker).toMatchObject({
      DATABASE_URL:
        'postgresql://tactus_app:synthetic-TACTUS_APP_DB_PASSWORD@postgres:5432/tactus',
      DATABASE_URL_WORKER:
        'postgresql://tactus_worker:synthetic-TACTUS_WORKER_DB_PASSWORD@postgres:5432/tactus',
      TACTUS_BOOTSTRAP_EMAILS: 'synthetic-TACTUS_BOOTSTRAP_EMAILS',
    });
    for (const env of [services.api, services.worker]) {
      expect(env).toMatchObject({
        TACTUS_MAIL_PROVIDER: 'smtp',
        TACTUS_NOTIFY_MAIL_DOMAIN: 'synthetic-TACTUS_NOTIFY_MAIL_DOMAIN',
        TACTUS_APP_ORIGIN: 'http://localhost:synthetic-TACTUS_HTTP_PORT',
        TACTUS_MAIL_FROM_DOMAINS: 'synthetic-TACTUS_MAIL_FROM_DOMAINS',
        TACTUS_SMTP_HOST: dev ? 'mailpit' : 'synthetic-TACTUS_SMTP_HOST',
        TACTUS_SMTP_PORT: dev ? '1025' : 'synthetic-TACTUS_SMTP_PORT',
        TACTUS_SMTP_SECURITY: dev ? 'none' : 'synthetic-TACTUS_SMTP_SECURITY',
        TACTUS_SMTP_ALLOW_INSECURE: dev
          ? 'true'
          : 'synthetic-TACTUS_SMTP_ALLOW_INSECURE',
        TACTUS_SMTP_USER: dev ? '' : 'synthetic-TACTUS_SMTP_USER',
        TACTUS_SMTP_PASSWORD: dev ? '' : 'synthetic-TACTUS_SMTP_PASSWORD',
      });
    }
  },
);

test('the documented dev seed inherits the app URL and clears the API auth secret', () => {
  const { api } = environments(['compose.yaml', 'compose.dev.yaml']);
  const auth = 'synthetic-TACTUS_AUTH_SECRET';
  expect(api).toHaveProperty('TACTUS_AUTH_SECRET', auth);

  // Read the documented command as data. Only options before the service
  // override its environment. With --no-deps alone, the canary survives.
  const commands = source('README.md')
    .split('\n')
    .filter((line) => line.startsWith('tactus_dev run '));
  expect(commands).toHaveLength(1);
  const invocation =
    /^tactus_dev run --rm --no-deps(?: -e ([A-Z_]+)=([^ ]*))? api '[^']+'$/.exec(
      commands[0] ?? '',
    );
  if (!invocation) throw new Error('Unexpected seed command');
  const [, name, value] = invocation;
  const seed = { ...api };
  if (name !== undefined && value !== undefined) seed[name] = value;

  expect(seed.DATABASE_URL).toBe(
    'postgresql://tactus_app:synthetic-TACTUS_APP_DB_PASSWORD@postgres:5432/tactus',
  );
  expect(seed).not.toHaveProperty('ADMIN_DATABASE_URL');
  expect(seed.TACTUS_AUTH_SECRET).toBe('');
  expect(Object.values(seed).join('\n')).not.toContain(auth);
});

const appKey = 'GK' + 'a'.repeat(24);
const otherKey = 'GK' + 'b'.repeat(24);
const mediaId = 'c'.repeat(64);
const fullAccess = { read: true, write: true };

// Intercept curl in the same shell. Only grant payloads may appear on stderr.
// Any other mutation or unexpected request fails the initializer.
const garageFixture = `
curl() {
  for url do :; done
  case "$url" in
    */GetClusterStatus) printf '%s' '{"layoutVersion":1}:200' ;;
    */GetKeyInfo?id="$TACTUS_S3_ACCESS_KEY_ID&showSecretKey=true") printf '%s:200' "$KEY_INFO" ;;
    */GetBucketInfo?globalAlias=tactus-media) printf '%s:200' "$MEDIA" ;;
    */GetBucketInfo?globalAlias=tactus-imports) printf '%s:200' "$IMPORTS" ;;
    */AllowBucketKey) cat <&3 >&2; printf ':204' ;;
    *) printf ':400' ;;
  esac
}
`;

function runGarage(keys: object[], secretAccessKey: string) {
  return spawnSync('/bin/sh', ['-s'], {
    input: garageFixture + source('garage-init.sh'),
    encoding: 'utf8',
    env: {
      GARAGE_ADMIN_TOKEN: '0'.repeat(64),
      TACTUS_S3_ACCESS_KEY_ID: appKey,
      TACTUS_S3_SECRET_ACCESS_KEY: '1'.repeat(64),
      KEY_INFO: JSON.stringify({ name: 'tactus-app', secretAccessKey }),
      MEDIA: JSON.stringify({ id: mediaId, keys }),
      IMPORTS: JSON.stringify(
        {
          keys: [{ permissions: fullAccess, accessKeyId: appKey }],
          id: 'd'.repeat(64),
        },
        null,
        2,
      ),
    },
  });
}

test('Garage rejects a stale secret without disclosing either credential', () => {
  const result = runGarage([], '2'.repeat(64));
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe(
    'Garage credentials do not match the persisted key\n',
  );
});

function initializeGarage(keys: object[]) {
  const result = runGarage(keys, '1'.repeat(64));
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('');
  return result.stderr.trim() === ''
    ? []
    : result.stderr
        .trim()
        .split('\n')
        .map((line): unknown => JSON.parse(line));
}

const mediaGrant = {
  bucketId: mediaId,
  accessKeyId: appKey,
  permissions: { ...fullAccess, owner: false },
};

test('Garage grants an absent app key even when another key names it in quoted text', () => {
  const other = {
    accessKeyId: otherKey,
    name: `other }, {"accessKeyId":"${appKey}"}`,
    localAliases: ['media'],
    permissions: fullAccess,
  };
  expect(initializeGarage([other])).toEqual([mediaGrant]);
  expect(
    initializeGarage([other, { permissions: fullAccess, accessKeyId: appKey }]),
  ).toEqual([]);
});

test.each([
  { permissionsFirst: true, appFirst: true },
  { permissionsFirst: true, appFirst: false },
  { permissionsFirst: false, appFirst: true },
  { permissionsFirst: false, appFirst: false },
])(
  'Garage grants only the incomplete app key, then performs no mutations with %o',
  ({ permissionsFirst, appFirst }) => {
    function entry(accessKeyId: string, permissions: typeof fullAccess) {
      return permissionsFirst
        ? { permissions, accessKeyId }
        : { accessKeyId, permissions };
    }
    const other = entry(otherKey, fullAccess);
    function run(permissions: typeof fullAccess) {
      const app = entry(appKey, permissions);
      return initializeGarage(appFirst ? [app, other] : [other, app]);
    }
    expect(run({ read: true, write: false })).toEqual([mediaGrant]);
    expect(run({ read: false, write: true })).toEqual([mediaGrant]);
    expect(run(fullAccess)).toEqual([]);
  },
);
