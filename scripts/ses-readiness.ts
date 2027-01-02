// Offline #389 evidence checker. A complete transcript still needs independent
// review against the implementation. It cannot enable sending or update #77.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

type Step = readonly [org: 'A' | 'B', stimulus: string, observed: string];

// Start each drill from two fresh synthetic orgs. Both include the same mailbox
// ("shared") and an unrelated control mailbox. Never record addresses or tokens.
function feedback(kind: 'permanent_bounce' | 'complaint'): readonly Step[] {
  return [
    ['A', 'deliver_shared', 'accepted'],
    ['B', 'misattributed_feedback', 'ignored'],
    ['B', 'deliver_shared', 'accepted'],
    ['A', kind, 'suppressed'],
    ['A', 'repeat_feedback', 'unchanged'],
    ['A', 'retry_shared', 'blocked'],
    ['B', 'deliver_shared', 'blocked'],
    ['B', 'deliver_control', 'accepted'],
    ['B', 'read_source_event', 'denied'],
  ];
}

export const drills = {
  signup: [
    ['A', 'public_signup', 'pending'],
    ['A', 'deliver_shared', 'blocked'],
    ['B', 'use_foreign_confirmation', 'denied'],
    ['A', 'deliver_shared', 'blocked'],
    ['A', 'confirm', 'confirmed'],
    ['A', 'deliver_shared', 'accepted'],
  ],
  added_notice: [
    ['A', 'add_member', 'notice_due'],
    ['A', 'deliver_shared', 'blocked'],
    ['A', 'send_notice', 'one_click'],
    ['A', 'repeat_addition', 'unchanged'],
    ['A', 'opt_out_of_notice', 'recorded'],
    ['A', 'deliver_shared', 'blocked'],
    ['B', 'deliver_shared', 'accepted'],
  ],
  list_unsubscribe: [
    ['A', 'required_list', 'one_click'],
    ['A', 'post_unsubscribe', 'recorded'],
    ['A', 'repeat_unsubscribe', 'unchanged'],
    ['A', 'retry_shared', 'blocked'],
    ['A', 'other_list', 'one_click'],
    ['B', 'required_list', 'one_click'],
  ],
  category_unsubscribe: [
    ['A', 'optional_notification', 'one_click'],
    ['A', 'post_unsubscribe', 'recorded'],
    ['A', 'optional_notification', 'inbox_only'],
    ['B', 'optional_notification', 'one_click'],
    ['A', 'mandatory_notification', 'manage_preferences_only'],
  ],
  bounce: feedback('permanent_bounce'),
  complaint: feedback('complaint'),
  quota: [
    ['A', 'last_daily_slot_concurrent', 'exactly_one_accepted'],
    ['A', 'retry_over_limit', 'blocked'],
    ['B', 'deliver_control', 'accepted'],
    ['A', 'next_day', 'accepted'],
  ],
  breaker: [
    ['A', 'bounce_threshold', 'tripped'],
    ['A', 'deliver_control', 'blocked'],
    ['B', 'deliver_control', 'accepted'],
    ['B', 'complaint_threshold', 'tripped'],
    ['B', 'deliver_control', 'blocked'],
  ],
  abuse_response: [
    ['A', 'report_abuse', 'queued'],
    ['A', 'signal', 'operator_alerted'],
    ['B', 'read_foreign_case', 'denied'],
    ['A', 'operator_restrict', 'audited_and_notified'],
    ['A', 'deliver_control', 'blocked'],
    ['B', 'deliver_control', 'accepted'],
    ['A', 'operator_restore', 'audited_and_notified'],
    ['A', 'deliver_control', 'accepted'],
  ],
} as const satisfies Record<string, readonly Step[]>;

const revision = z.string().regex(/^(?!0{40}$)[a-f0-9]{40}$/);
export const additionSource = z.enum(['admin', 'import']);
const evidence = z.strictObject({
  additionSource: additionSource.optional(),
  revision,
  traces: z.record(z.string(), z.unknown()),
});

/** Only emit fixed control identifiers. Raw event data and parse errors are private. */
export function checkSesEvidence(
  candidate: unknown,
  input: unknown,
  expectedAdditionSource?: unknown,
) {
  const result = evidence.safeParse(input);
  if (
    !result.success ||
    result.data.revision !== candidate ||
    (expectedAdditionSource !== undefined &&
      result.data.additionSource !== expectedAdditionSource) ||
    Object.keys(result.data.traces).some((key) => !Object.hasOwn(drills, key))
  ) {
    throw new Error('Invalid SES drill evidence.');
  }
  const missing: string[] = [];
  const failed: string[] = [];
  for (const [control, required] of Object.entries(drills)) {
    if (!Object.hasOwn(result.data.traces, control)) missing.push(control);
    else if (!isDeepStrictEqual(result.data.traces[control], required))
      failed.push(control);
  }
  return { complete: !missing.length && !failed.length, missing, failed };
}

if (import.meta.main) {
  try {
    const input: unknown = JSON.parse(readFileSync(0, 'utf8'));
    const report = checkSesEvidence(process.argv[2], input, process.argv[3]);
    console.log(JSON.stringify(report));
    if (!report.complete) process.exitCode = 1;
  } catch {
    console.error('Invalid SES drill evidence.');
    process.exitCode = 1;
  }
}
