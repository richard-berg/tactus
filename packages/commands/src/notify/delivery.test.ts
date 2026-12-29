import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  PERSON_LINKED,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { CommandForbidden, TimeTravelActiveError } from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  failNotificationDeliveryCommand,
  sendNotificationDeliveryCommand,
} from './delivery.ts';

dbTest(
  'invariant 16: only the delivery worker may send or fail, and never under time travel',
  async ({ freshDb }) => {
    const pool = freshDb.appPool();
    for (const definition of [
      sendNotificationDeliveryCommand,
      failNotificationDeliveryCommand,
    ]) {
      expect(commands).toContain(definition);
      const command = commands.find((c) => c.type === definition.type);
      if (!command) throw new Error('Missing delivery command');
      const input =
        definition === failNotificationDeliveryCommand
          ? {
              deliveryId: SYNTHETIC_REQUEST_ID,
              errorKind: 'gate_error',
              errorCode: null,
            }
          : { deliveryId: SYNTHETIC_REQUEST_ID };
      for (const actor of [
        { kind: 'person', id: PERSON_LINKED } as const,
        systemActor('job.synthetic_other'),
      ]) {
        await expect(
          runCommand(pool, context({ orgId: ORG_A, actor }), command, input),
        ).rejects.toBeInstanceOf(CommandForbidden);
      }
      const ctx = context({
        orgId: ORG_A,
        actor: systemActor('job.notify.deliver_email'),
      });
      await expect(
        runCommand(
          pool,
          { ...ctx, timeTravel: { instant: SYNTHETIC_NOW } },
          command,
          input,
        ),
      ).rejects.toBeInstanceOf(TimeTravelActiveError);
    }
  },
);
