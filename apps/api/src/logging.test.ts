// The log format follows the environment (#50).
import { FixedClock, Temporal } from '@tactus/clock';
import { redactionPolicy } from '@tactus/observability';
import { captureLogs } from '@tactus/observability/testing';
import { expect, test } from 'vitest';
import { createAppLogger } from './logging.ts';

function record(env: Record<string, string>) {
  const logs = captureLogs();
  createAppLogger(env, {
    clock: new FixedClock(Temporal.Instant.from('2026-11-01T12:00:00Z')),
    policy: redactionPolicy([]),
    destination: logs.destination,
  }).info('started');
  return logs.records()[0];
}

test('without GOOGLE_CLOUD_PROJECT, the default format', () => {
  expect(record({})).toEqual({
    level: 'info',
    time: '2026-11-01T12:00:00Z',
    msg: 'started',
  });
});

test('with GOOGLE_CLOUD_PROJECT, the Cloud Logging format', () => {
  expect(record({ GOOGLE_CLOUD_PROJECT: 'demo-project' })).toMatchObject({
    severity: 'INFO',
    message: 'started',
  });
});
