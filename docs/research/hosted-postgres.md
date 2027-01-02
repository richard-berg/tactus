# Hosted Postgres decision evidence · January 2, 2027

For #382, #123 and #125. **Keep real data blocked.** Neon Free remains the proposed synthetic starting point under [ADR-014](../technical-design.md#adr-014-hosting-cloud-run--neon-postgres). No hosted controls were exercised. The comparison below uses vendor documentation. A price that fits the example does not establish either audit coverage or permission to activate.

## Which controls can we demonstrate?

| Option | Ordinary, emergency and failed sessions | Retention, recovery and work to operate |
| --- | --- | --- |
| Neon Free | [Postgres telemetry](https://neon.com/docs/introduction/postgres-logs) filters to selected messages, including some PgBouncer authentication failures. It omits connection logs. Neither successful direct logins nor a complete failed-login stream can be inferred. A console action or Secret Manager read cannot identify the person behind a database session. | [Plans](https://neon.com/docs/introduction/plans) describe 30 days of beta logs, one day of metrics, no log export and up to six hours of restore history limited to 1 GB of changes per project. Enabling telemetry restarts computes. Easy to suspend, but manual dashboard review cannot meet the alert requirement. |
| Neon Launch / Scale | Launch still lacks export. Scale offers [OpenTelemetry export](https://neon.com/docs/guides/opentelemetry). Test full server logs, proxy failures and separate administrative events before relying on them. A shared role alone cannot establish attribution. | [Paid restore history](https://neon.com/docs/introduction/plans) can reach 7 days on Launch and 30 on Scale. Verify configured retention, collector outages, access controls and redaction before export. Budget for the collector and destination. This path preserves the existing database architecture. |
| Supabase Free | [Database logs](https://supabase.com/docs/guides/observability/logs) need separate direct and pooled tests. [Platform audit logs](https://supabase.com/docs/guides/security/platform-audit-logs) require Team or Enterprise. Application authentication events cannot substitute for database authentication. | [Free](https://supabase.com/pricing) gives one day of database logs without continuous drains. Arrange [independent backups](https://supabase.com/docs/guides/platform/backups). Requalify roles, TLS, extensions, networking, suspension and preview isolation. Pro starts at $25/month before any drain and still lacks platform audit logs. |
| Local Compose | Use only synthetic identities to rehearse role separation, login capture and restore. Local observations cannot qualify a hosted control plane. | No new hosting charge. Operator maintains local storage, isolation and cleanup. This keeps development moving while hosted evidence is incomplete. |

For all hosted options require separate projects, no standing human production access, verified TLS and an approved temporary identity for emergencies. Confirm region, subprocessors, operator access, deletion and retention at every sink. Even filtered logs can carry role and application names. Treat these as untrusted. Restrict raw evidence at source. Never copy SQL, parameters, failed rows, addresses, connection strings or identities into notifications, CI or tickets.

## Monthly sensitivity check in USD before credits

The [executable examples](../../scripts/hosted-postgres.test.ts) use synthetic combined reservations, not measured bills. Reserve $1 for staging Cloud Run, $2 for production Cloud Run, $0.50 for preview and pin compute, $0.50 for locked exports and drills, $0.25 each for objects, image retention, transfer and mail/secrets, and $1 for alerts and log collection. Total outside Postgres is $6. Count preview and pin compute against the staging Cloud Run limit if hosted there. The $3 and $7 Cloud Run caps cannot both be consumed while other services cost money.

For two projects each using 10 CU-hours, 0.5 GB-month of data, 0.5 GB-month of paid restore history where applicable and 1 GB of public transfer, assume no extra branch, snapshot or network charges. Apply [Neon list rates](https://neon.com/docs/introduction/plans) to total usage. Ignore promotional credits and invoice waivers.

| Scenario | Additional monthly cost | Combined | Fits $10? |
| --- | ---: | ---: | --- |
| Free within quotas | $0 | $6 | Yes, audit gap remains |
| Launch | 20 × $0.106 + $0.35 + $0.20 | $8.67 | Yes, same export gap |
| Scale | 20 × $0.222 + $0.35 + $0.20 | $10.99 | No |
| Scale at 14 combined CU-hours | 14 × $0.222 + $0.35 + $0.20 | $9.658 | Only under these assumptions |
| Supabase Free / Pro | $0 / at least $25 | $6 / at least $31 | Only Free, audit gap remains |

Reprice before activation and after beta or quota changes. Include all projects, worker/listener uptime, branch deltas, drills, log volume and transfer. Recheck storage and compute limits per project. Unknown prices, stale estimates or missing controls require operator review. Never fund an upgrade by dropping recovery or alerts.

## Operator evidence still needed

Use the [alert checklist](../../infra/README.md#evidence-required-before-real-imports) with disposable synthetic staging after separate authorization. Keep a restricted timeline with one row for each test below. Record plan, environment, project and branch identifiers, approved role and workload mapping, opaque identity reference, event type, result, source and receipt instants, alert latency, retention observed and monthly cost delta. Publish only redacted aggregate results. No row has passed yet.

1. Exercise API, worker, migrator and backup sessions from approved workloads. Repeat from an unexpected source and the wrong environment. Test direct and pooled paths, owner login and failed authentication before a session exists. Require alerts within minutes for each unexpected event and evidence even when notification rate limits apply.
2. Correlate approved grant, login, action, revoke or expiry and denied reuse for a temporary emergency actor. Include branch, membership, role, restore and credential changes outside the application. Verify independent attribution through revocation and the org notification procedure.
3. Check synthetic canaries at source, collector and destination, including failed statements. Test an unavailable sink, delayed events and replay. Verify detection of missing coverage and that ordinary activity does not page. Measure actual retention and access to the evidence after rotation.
4. Time recovery from both recent history and a separate 35-day locked export (#48) into an isolated target. Verify role posture, tenant isolation, row counts and application reads. Record observed data loss and recovery duration against #92. Keep provider recovery and independent export evidence separate.

Any missing event, unsafe disclosure, failed recovery or unpriced dependency keeps #83 on hold. Submit measured gaps and alternatives to the operator before changing provider, permissions, paid plan or budget.
