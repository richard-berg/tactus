// Invariant 10 also covers Node's and the SDK's default fatal diagnostics (#189).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { canary, expectNoCanaries } from './testing.ts';

const child = fileURLToPath(
  new URL('./fixtures/fatal-child.ts', import.meta.url),
);

for (const mode of ['sentry', 'no DSN']) {
  test.each(['unhandled rejection', 'uncaught exception'])(
    `${mode}: %s exits 1 without printing the reason`,
    (origin) => {
      const secret = canary('query-param');
      const { status, stdout, stderr, error } = spawnSync(
        process.execPath,
        // Only suppress the SDK's module.register() deprecation warning on Node 26.
        [
          '--disable-warning=DEP0205',
          '--conditions=@tactus/source',
          child,
          mode,
          origin,
          secret,
        ],
        { env: { SENTRY_DEBUG: 'true' }, encoding: 'utf8', timeout: 25_000 },
      );
      expect(error).toBeUndefined();
      expectNoCanaries([stdout, stderr], [secret]);
      expect(stderr).toBe('');
      expect(status).toBe(1);
      const [record, ...envelopes] = stdout.trim().split('\n');
      expect(JSON.parse(record ?? '')).toMatchObject({
        level: 'fatal',
        msg: origin,
      });
      if (mode === 'sentry') {
        // The SDK also sends a session envelope for a crash.
        const events = envelopes.filter((line) =>
          line.includes('"type":"event"'),
        );
        expect(events).toHaveLength(1);
        expect(events[0]).toContain('"level":"fatal"');
        expect(events[0]).toContain('"handled":false');
        expect(events[0]).toContain('Failed query: select $1');
      } else {
        expect(envelopes).toEqual([]);
      }
    },
  );
}
