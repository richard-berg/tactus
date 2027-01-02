# Delivery sequence · January 2, 2027

[Operator decisions D01–D30](decisions/2027-01-02-operator-decisions.md) apply across milestones. This assessment uses main at `31c1b734` and the [open backlog](https://github.com/tactus-project/tactus/issues). Recheck merged work before starting each slice. The first end-to-end target is a **synthetic hosted import and replay**. The [local round trip](https://github.com/tactus-project/tactus/pull/373) already exercises both sources. Hosted secret storage, worker activation and deployment evidence remain open.

## Start in parallel

| Workstream | Start now | Next dependency or proof |
| --- | --- | --- |
| Trust and release | #43 private saved plans, browser and CLI review, risk classification. #44 scoped identities. #386 schema compatibility evidence. | #45 separate trusted workflow source from tagged candidate and exercise both release paths. Prove different permissions for prerelease and stable tags. |
| Runtime | #382 compare audit and recovery controls early. #383 implement fair batching with a fake clock. #384 test priority admission under the cap. | #123 integrate wakeups, TLS, health, budgets and role isolation. Failed provider evidence blocks real data. Continue synthetic development. |
| Import | #47 finish Secret Manager and R2 integration against test doubles. #126 and #127 inventory gaps against #370–#374. | Test credential replacement, guarded fetch, snapshot cleanup, replay and wipe across tenants. Operator provisions scoped tokens in #153 after buckets exist. |
| Attendance | #185 correct the preset and preserve cutoff regressions. #377 version and adopt policies. #378 implement shared conditions and explanations. | #379 simulation and #380 action processing depend on both contracts. #381 warnings use #378. Test duplicate suppression, historical reads and authorized overrides. |
| Mail and safety | #388 enforce staging restrictions. #155 finish offline SES and DNS evidence. #48 and #125 develop restore and alert checks. | #88 preferences and #89 suppression and abuse handling feed #389 evidence then #77. Sandbox delivery tests for #8 are separate from unrestricted sending. |
| Preview and edge | #385 access controls, #148 origin protection and #147 redaction can use local fixtures. | #46 selective preview lifecycle uses #45, #152 and #385. Verify #124 inbox containment. #387 pins use #384 budget admission and verified releases. Neither blocks the first synthetic import. |

## Integration and acceptance

1. **Prepare staging.** Operator bootstrap and review of inventory, state and effective permissions precede #43 and #44 activation. Resolve the first trusted digest with #45 and #123 before injecting credentials. Test release and migration failures in isolation. Obtain paired first-apply evidence and a no-change follow-up. Never assign application secrets to a placeholder.
2. **Exercise one synthetic tenant alongside a second isolation control.** Combine #45, #123, #148, #47, #153, #126 and #127. Verify operator sign-in, provenance, migration posture, private storage, on-demand processing, replay, restore and restricted mail. Exercise unauthorized and cross-tenant requests. Capture only redacted evidence.
3. **Verify the production boundary.** #2 requires the applicable #6 controls, including #48 locked 35-day exports and an isolated restore, #125 attributable alerts, and tested credential, export, logging and delivery boundaries. Verify the exact approved production release with synthetic data. Require separate approval for deployment and explicit operator sign-off for #83. Keep real data in production and the org in evaluation.
4. **Compare and cut over.** #7 and #9 need the operator's historical comparisons after #83. Verify #8 containment and #10 accessibility, screenshots and policy behavior. Check #5 fixtures independently. Rehearse #87 final import and #92 rollback before cutover. Preserve go-live, external mail and public signup gates.

## Continue across milestones

Start #84 abuse controls, #85 remaining model contracts and #86 audience semantics alongside the first wave. Reuse them in #87 imports, #88 notifications, #89 mail, #90 web and #91 native flows. Start independent client shells, synthetic flows and #93 read-only demo work immediately. Share API contracts before integrating clients. Coordinate migrations and generated contracts through one integration owner per change. Keep time-sensitive operator work (#80–#82, #103) visible.

#272 precedes k6 benchmarking only. Track #187 dependency policy, #200 review governance and #274 queue qualification separately. Preserve existing checks, permissions and review obligations. Continue unblocked implementation while awaiting specific approvals, with separate worktrees, independent review and reproducible verification for each candidate.
