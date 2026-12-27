# Tactus

A free, open-source ensemble-management app for choirs and other performing-arts groups: rosters, productions, rehearsals, RSVPs, attendance, mailing lists, music library, and more.

The goal is to be the "lichess to ChoirGenius's chess.com": one free, donation-funded hosted instance with every feature included, which you can also self-host.

## Status

Phase 0 (evaluation) is being built, due 2027-03-31. Planning is complete: [product requirements](docs/product-requirements.md), the [technical design](docs/technical-design.md) (ADR-001 to ADR-035), and the [domain model](docs/domain-model.md). The platform domain is `jointactus.com`. The first target is Cantori New York, replacing its ChoirGenius, Monday.com, and Python/Azure Functions stack, with a full migration planned for September 2027. Work is tracked in the "Tactus" GitHub Project ([ADR-020](docs/technical-design.md#adr-020-testing-and-the-agent-workflow)); agents follow [AGENTS.md](AGENTS.md).

## Development

Run all pre-push test suites in a [Linux devcontainer](.devcontainer/README.md), including `pnpm verify --all`. Use Windows only for a development spike that specifically requires Windows. The worker shutdown tests depend on Linux signal handling.

Prerequisites:

- Node 26 (see [.nvmrc](.nvmrc)). With fnm or nvm: `fnm use` / `nvm use`.
- pnpm 12. Node 26 no longer bundles Corepack, so install pnpm yourself (`npm install -g pnpm`). It switches to the version pinned in `packageManager` automatically.

Commands, run from the repo root:

| Command             | What it does                                        |
| ------------------- | --------------------------------------------------- |
| `pnpm install`      | Install dependencies                                |
| `pnpm verify`       | Format, then check only what changed (add `--all` for everything) |
| `pnpm typecheck`    | Type-check every package (Turborepo, cached)        |
| `pnpm lint`         | ESLint with typescript-eslint `strict-type-checked` |
| `pnpm lint:hard-rules` | The hard rules alone, ignoring disable comments (part of `pnpm lint`) |
| `pnpm infra:check`  | Validate [OpenTofu configuration](infra/README.md) and run mock plans with the pinned CLI |
| `pnpm check:migrations` | Fails if a landed migration changed (part of `pnpm verify`) |
| `pnpm test`         | Vitest in every package                             |
| `pnpm build`        | Compile every package to `dist/`                    |
| `pnpm format`       | Format with Prettier                                |
| `pnpm format:check` | Check formatting without writing                    |

The agent harness ([guide](.devcontainer/README.md)):

| Command             | What it does                                        |
| ------------------- | --------------------------------------------------- |
| `pnpm drive`        | The autonomous driver, in the devcontainer          |
| `pnpm deep-review`  | Merged changes to sensitive code that wait for a deep review |
| `pnpm agent:merge`  | Merge Pi's green PRs that match their briefs        |
| `pnpm pi:runs`      | Unattended Pi builds of briefed issues              |
| `pnpm pi:usage`     | What Pi cost, per issue, model, and day             |
| `pnpm claude:usage` | What Claude Code cost, per session                  |

Turborepo sends anonymous telemetry unless you opt out: `pnpm exec turbo telemetry disable`.

Layout and conventions: [ADR-002](docs/technical-design.md#adr-002-monorepo).

## Docs

- [Product requirements](docs/product-requirements.md)
- [Technical design](docs/technical-design.md)
- [Domain model](docs/domain-model.md)
- [Current stack (Cantori)](docs/current-stack.md)

Research:

- [Competitor landscape](docs/research/competitor-landscape.md)
- [HarmonySite teardown](docs/research/harmonysite-teardown.md)
- [Incumbent internals](docs/research/incumbent-internals.md)

## License

[AGPL-3.0](LICENSE). SDKs, API clients, and embeddable widgets will use a permissive license (MIT/Apache).
