import { FixedClock } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { ORG_A, ORG_B, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect, test } from 'vitest';
import { parseSettings, runWorker } from './run-worker.ts';

const urls = {
  DATABASE_URL_WORKER: 'postgres://tactus_worker@localhost/synthetic',
  DATABASE_URL: 'postgres://tactus_app@localhost/synthetic',
};

test('the worker rejects invalid Monday org IDs before opening connections and never reports their values', async () => {
  const marker = canary('invalid-org');
  const clock = new FixedClock(SYNTHETIC_NOW);
  const logs = captureLogs();
  const reports: string[] = [];
  const code = await runWorker({
    env: { ...urls, TACTUS_MONDAY_IMPORT_ORGS: ORG_A + ',' + marker },
    args: ['--once'],
    clock,
    log: createLogger({
      clock,
      policy: redactionPolicy([]),
      destination: logs.destination,
    }),
    reportFailure(message) {
      reports.push(message);
    },
    signals: {
      once() {
        throw new Error('Invalid settings must stop startup');
      },
    },
    taskHandlers: [],
    cronHandlers: [],
  });
  const msg = 'TACTUS_MONDAY_IMPORT_ORGS contains an invalid entry';
  expect(code).toBe(1);
  expect(logs.records()).toEqual([
    { level: 'fatal', msg, time: SYNTHETIC_NOW.toString() },
  ]);
  expect(reports).toEqual([msg]);
  expectNoCanaries([logs.text(), reports], [marker, ORG_A]);
});

test('the worker starts with Monday disabled unless the org is explicitly listed', () => {
  for (const env of [
    urls,
    { ...urls, TACTUS_MONDAY_IMPORT_ORGS: '  ' },
    { ...urls, TACTUS_MONDAY_IMPORT_ORGS: ORG_A },
  ]) {
    const settings = parseSettings({ env, args: [] });
    if ('problem' in settings)
      throw new Error('Expected valid worker settings');
    const enabled =
      'TACTUS_MONDAY_IMPORT_ORGS' in env &&
      env.TACTUS_MONDAY_IMPORT_ORGS === ORG_A;
    expect(settings.importFlags.connectorEnabled(ORG_A, 'monday')).toBe(
      enabled,
    );
    expect(settings.importFlags.connectorEnabled(ORG_B, 'monday')).toBe(false);
  }
});
