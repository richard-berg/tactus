# SES production access evidence

**January 2, 2027 · #389 · Hold #77.** The delivery and infrastructure tests below cover individual safeguards. No end-to-end run demonstrates all nine controls. Keep production access, sandbox verification, go-live and permission to send to members separate. The operator can apply as soon as the evidence is reviewed. There is no calendar prerequisite.

## Checklist

Use fresh synthetic orgs A and B for each drill. Both have an eligible test mailbox in common and a distinct control mailbox. Give them independent lists, preferences, counters and admin sessions. Record attempts at the final handoff to a recording transport. A blocked attempt must produce **zero** provider calls, including retries. A successful attempt must produce exactly one. Inspect persisted outcomes under each tenant and verify diagnostics contain no planted personal values.

| Drill | Proof required from the implementing test | Existing evidence and gap |
| --- | --- | --- |
| `signup` | Public signup requires double opt-in. A foreign confirmation cannot release A's pending recipient. | [List consent](technical-design.md#adr-029-org-signup-gate-and-abuse-controls-accepted-2026-10-11) specifies the rule. #89 still needs signup, confirmation and delivery tests. |
| `added_notice` | Run for both admin additions and imports. Hold list mail until the one-time notice. Retry the addition, opt out through the notice and verify the next list attempt is blocked only in A. | [AddedNotice](domain-model.md#14-platform-governance-adr-029) is planned. The [offline drill](../scripts/ses-drills.ts) runs both sources against local notice state. #89 needs storage and dispatch evidence. |
| `list_unsubscribe` | Even a required list offers one-click opt-out. Repeated POSTs have one effect. Retry is blocked for that list alone. | [One-click tests](../packages/mail/src/one-click.test.ts) exercise the recorded MIME headers and both POST encodings. #89 needs authenticated links, durable scope and delivery checks. |
| `category_unsubscribe` | Opting out of an optional category in A leaves the inbox intact. B retains email. Mandatory notifications offer preference management only. | [Notification planner](../packages/notify/src/notifications/plan.ts) reports missing preferences, unsubscribe and open tracking. [Delivery tests](../packages/mail/src/notifications.test.ts) cover inbox-only commits, retries and live refusal. #88 owns the [go-live gates](../packages/commands/src/people/go-live-gates.ts). |
| `bounce`, `complaint` | Independently exercise permanent bounce and complaint. Reject misattributed feedback. Process authenticated feedback once. Suppress the normalized mailbox across orgs, including queued retries. B can still reach a different recipient and cannot read A's event. | [Offline SES tests](../infra/modules/ses/tests/contract.tftest.hcl) check suppression settings and SNS event types with sending disabled. The [feedback tests](../packages/mail/src/ses-feedback.test.ts) bind documented SES events to the provider receipt, account, tenant configuration set and envelope. The [offline drill](../scripts/ses-drills.ts) uses a recording SES client to count requests and local suppression state to exercise replay. #89 still needs authenticated ingestion, durable send receipts and deduplication, [global suppression](domain-model.md) and delivery rechecks. |
| `quota` | Two concurrent sends compete for one remaining daily slot. Deny the excess and its retry. B remains independent. Demonstrate recovery on the next day. | [Offline quota tests](../packages/domain/src/mail-quota.test.ts) and the [synthetic drill](../scripts/ses-drills.ts) exercise one contested atomic counter per tenant and supplied day across list and notification mail. The counter is local to the drill. #84 and #89 still need durable transactional accounting, retry deduplication and handoff evidence. |
| `breaker` | Inject bounce pressure in A and complaint pressure in B independently. Trip before the shared account is at risk. Check an unrelated address in each org so suppression alone cannot pass. | [Tenant naming](../scripts/ses-names.test.ts) and [SES destination plans](../infra/modules/ses/tests/contract.tftest.hcl) identify the affected tenant. #84 and #89 need application counters, trip and recovery tests. |
| `abuse_response` | Exercise reporting, queue ownership and operator alerts. Restrict only A, verify the audit and admin notification, then restore it through authorized action. | [Enforcement](technical-design.md#adr-029-org-signup-gate-and-abuse-controls-accepted-2026-10-11) remains to be implemented in #84 and #89. No alert delivery or incident drill has been demonstrated. |

## Offline drill checker

Run `pnpm exec vitest run scripts/ses-readiness.test.ts` to exercise the [checker](../scripts/ses-readiness.ts) with synthetic traces. Its positive fixture tests the checker itself. It supplies no product evidence.

Each implementation test should emit a normalized trace made from **observed** results. Use only the ordered triples of synthetic org alias, stimulus and result in [the drill list](../scripts/ses-readiness.ts). Keep tokens, addresses, headers, event bodies and provider errors out of the file. For `one_click`, verify both headers, exercise the scoped POST and check the persisted opt-out. For `audited_and_notified`, inspect the committed audit and intended admin notification using synthetic sinks. Attribute feedback using the original delivery, tenant and configuration set. Record the observed effects only after those assertions pass.

A partial report can start with an empty `traces` object. Run this from the repository root using a separately verified candidate commit.

```sh
node scripts/ses-readiness.ts "$candidate_sha" < redacted-drills.json
```

```json
{
  "revision": "1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a",
  "traces": {}
}
```

A missing, malformed, reordered or failed trace or a revision mismatch exits nonzero. A complete report confirms the expected sequence only. The checker cannot authenticate the producer, inspect a deployment or grant permission. Independently review the source, passing tests and CI links at the same revision. Run a separate complete report for each addition path and keep both links. The [synthetic mail drill](../packages/notify/README.md#synthetic-mail-drills) records the selected `admin` or `import` path as `additionSource`. Pass the expected path as the second argument to the checker. It rejects missing or mismatched provenance when an expected path is supplied. Both paths still produce partial reports.

## Operator handoff

1. Confirm the probation cap, daily boundary, measurement windows, minimum samples, breaker thresholds and recovery criteria before activating controls. The examples in ADR-029 do not set those values.
2. Record the exact implementation revision, synthetic test names, redacted results, links to successful CI and independent review, and any remaining gaps on #389. Exercise staging containment separately under #388 and #155. Preserve the separate preview capture and replay tests.
3. Once every control is demonstrated, hand the reviewed evidence to the operator for #77. No script here submits a request, activates a provider, subscribes a topic or sends mail.
