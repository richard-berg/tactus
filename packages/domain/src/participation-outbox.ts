// ADR-030. Persist this queue only on the paired device. Never put its
// contents in errors or telemetry. Private attendance notes are online-only.
import { z } from 'zod';
import { RecordAttendanceInput, RecordRsvpInput } from './attendance.ts';
import { IsoInstant } from './structure.ts';

const id = z.uuid().toLowerCase();
const binding = z.strictObject({ orgId: id, credentialId: id });
const common = { ...binding.shape, idempotencyKey: z.uuidv7().toLowerCase() };
const write = z.discriminatedUnion('type', [
  z.strictObject({
    ...common,
    type: z.literal('rsvp.record'),
    input: RecordRsvpInput.extend({
      recordedAt: IsoInstant,
      source: z.literal('self'),
    }).strict(),
  }),
  z.strictObject({
    ...common,
    type: z.literal('attendance.record'),
    input: RecordAttendanceInput.omit({ attendanceNote: true })
      .extend({ recordedAt: IsoInstant })
      .strict(),
  }),
]);
export type OfflineParticipationWrite = z.output<typeof write>;

const outcome = z.enum([
  'applied',
  'unchanged',
  'superseded',
  'denied',
  'revoked',
  'retry',
]);
interface Device {
  // Re-resolve after each reply. An account switch or a revoked session
  // must stop the queue before another write leaves the device.
  current(): unknown;
  dispatch(item: OfflineParticipationWrite): Promise<unknown>;
}

function invalid(): never {
  throw new Error('Invalid offline participation queue.');
}

/** Restore a single device and org partition. Identical re-enqueues collapse,
 * while reuse of an idempotency key for different data fails before dispatch. */
export function participationQueue(input: unknown) {
  const checked = z.array(write).safeParse(input);
  if (!checked.success) return invalid();
  const entries = new Map<string, OfflineParticipationWrite>();
  const first = checked.data[0];
  for (const item of checked.data) {
    if (item.orgId !== first?.orgId || item.credentialId !== first.credentialId)
      return invalid();
    const prior = entries.get(item.idempotencyKey);
    if (prior && JSON.stringify(item) !== JSON.stringify(prior))
      return invalid();
    entries.set(item.idempotencyKey, item);
  }
  return [...entries.values()];
}

/** Replay in submission order. A lost acknowledgment retains the same key
 * and device time. The server re-authorizes and decides conflicts. */
export async function replayParticipation(input: unknown, device: Device) {
  const pending = participationQueue(input);
  const acknowledged: {
    idempotencyKey: string;
    outcome: 'applied' | 'unchanged' | 'superseded';
  }[] = [];
  for (const [index, item] of pending.entries()) {
    const stop = (reason: 'denied' | 'retry') => ({
      acknowledged,
      pending: pending.slice(index),
      reason,
    });
    // Only the storage adapter can erase all orgs on sign-out. Never let
    // a late reply recreate a signed-out or revoked partition.
    const inactive = () => {
      const current = binding.safeParse(device.current());
      return (
        !current.success ||
        current.data.orgId !== item.orgId ||
        current.data.credentialId !== item.credentialId
      );
    };
    const discard = {
      acknowledged: [],
      pending: [],
      reason: 'discard' as const,
    };
    if (inactive()) return discard;
    let response: unknown;
    try {
      response = await device.dispatch(write.parse(item));
    } catch {
      return inactive() ? discard : stop('retry');
    }
    const result = outcome.safeParse(response);
    if (inactive() || result.data === 'revoked') return discard;
    if (!result.success || result.data === 'retry') return stop('retry');
    if (result.data === 'denied') return stop('denied');
    acknowledged.push({
      idempotencyKey: item.idempotencyKey,
      outcome: result.data,
    });
  }
  return { acknowledged, pending: [], reason: 'complete' as const };
}
