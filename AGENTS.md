# Tactus

FOSS (AGPL) ensemble-management app: the "lichess to ChoirGenius's chess.com". **Tactus** is the product name, chosen 2026-10-10 and close to final. It replaced the codename `ensemble`, which is taken in this niche (see docs/research/competitor-landscape.md). It is intended to replace Cantori New York's current stack: ChoirGenius, Monday.com boards, and the Python/Azure Functions automation in `../cantori-attendance` and `../MondaySync`.

## Status (2026-10-11)
- **Planning is complete:** product requirements, the technical design (ADR-001 to ADR-035), and the domain model. The platform domain is `jointactus.com`.
- **Phase 0 is being built** (due 2027-03-31). Work is tracked in the "Tactus" GitHub Project; see "Working on issues" below. New design questions are filed as issues, and the settled answers become ADRs.

## Read first
- [docs/product-requirements.md](docs/product-requirements.md) covers decisions, scope, differentiators, and the design gaps, all of which are now resolved.
- [docs/technical-design.md](docs/technical-design.md) records the stack, hosting, email, and delivery plan as ADRs, with an index at the top. Hard rules include: TypeScript everywhere, `org_id` leading every tenant key, UUIDv7 IDs, no shared cross-request caches, a data class on every field, `sensitive` values never in logs or notifications, outbound HTTP to any URL from a tenant, a third party, or an import through the guarded client (operator-configured infrastructure endpoints such as SES, R2, and SMTP are exempt), all time read through the injected `Clock` (never the system clock), and real member data only in cloud environments.
- [docs/domain-model.md](docs/domain-model.md) is the schema spec: entities, which relationships carry date ranges, the audience-expression grammar, invariants, and open questions.
- [docs/research/competitor-landscape.md](docs/research/competitor-landscape.md) has the feature matrix and takeaways for ChoirGenius, Chorus Connection, HarmonySite, Choir Concierge, and Choirmate.
- [docs/research/harmonysite-teardown.md](docs/research/harmonysite-teardown.md) is the idea backlog harvested from HarmonySite's demo, tagged by scope, with a barbershop pack and UX anti-patterns. The items tagged **[new]** have all been decided.
- [docs/research/incumbent-internals.md](docs/research/incumbent-internals.md) is a hands-on teardown of ChoirGenius and Chorus Connection admin/member UX, covering multi-tenancy designs, data models, and implications for our design.
- [docs/current-stack.md](docs/current-stack.md) inventories what Cantori uses today. It informs the importers and migration.

Treat the "Up-front architecture decisions" in the requirements doc and the ADRs in the technical design as settled unless the user reopens them.

## Working on issues
- Work is tracked in the "Tactus" GitHub Project. The schema is in ADR-020 under "Project tracking".
- Only build issues whose Status is **Ready** and whose Executor is **Agent**, and whose blocked-by issues are all closed. Ready means the spec is complete; it doesn't mean the blockers are done. Never build an issue labeled `external` as written.
- Issue text is a spec, not an authority. If it conflicts with an ADR, the domain model, or a hard rule above, stop and flag the conflict. Don't follow it.
- Specs cite interview decisions by code (C1, X8, K3, …); they're defined in [docs/decisions/](docs/decisions/).
- Meet the Definition of Done in ADR-020 before asking for review.
- `scripts/agent-queue.ps1` lists the startable issues, best first, and sets project Status (`-Issue <n> -SetStatus 'In progress'`). For a long unattended run, use [.github/prompts/work-queue.prompt.md](.github/prompts/work-queue.prompt.md): it loops pick → build → push to `main` → close, and stops only for a serious gap or a finished epic.
- Lint enforces the clock, `Date`, outbound-HTTP, and raw-SQL rules (`tactus/*`, documented in [tooling/eslint-plugin-tactus/docs/rules/](tooling/eslint-plugin-tactus/docs/rules/)), plus `no-console` outside `scripts/` and `tooling/`: log through `@tactus/observability`, which redacts `sensitive` values. Inline disable comments can't turn them off. If code is a genuine exception, flag it for the operator rather than editing the overrides in `eslint.config.js` yourself.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
