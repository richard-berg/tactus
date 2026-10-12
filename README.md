# Tactus

A free, open-source ensemble-management app for choirs and other performing-arts groups: rosters, productions, rehearsals, RSVPs, attendance, mailing lists, music library, and more.

The goal is to be the "lichess to ChoirGenius's chess.com": one free, donation-funded hosted instance with every feature included, which you can also self-host.

## Status

Early design. Product requirements and the v0 technical design are done, and the monorepo skeleton exists. The first target is Cantori New York, with a full migration planned for September 2027.

## Development

Prerequisites:

- Node 26 (see [.nvmrc](.nvmrc)). With fnm or nvm: `fnm use` / `nvm use`.
- pnpm 12. Node 26 no longer bundles Corepack, so install pnpm yourself (`npm install -g pnpm`). It switches to the version pinned in `packageManager` automatically.

Commands, run from the repo root:

| Command             | What it does                                        |
| ------------------- | --------------------------------------------------- |
| `pnpm install`      | Install dependencies                                |
| `pnpm typecheck`    | Type-check every package (Turborepo, cached)        |
| `pnpm lint`         | ESLint with typescript-eslint `strict-type-checked` |
| `pnpm test`         | Vitest in every package                             |
| `pnpm build`        | Compile every package to `dist/`                    |
| `pnpm format`       | Format with Prettier                                |
| `pnpm format:check` | Check formatting without writing                    |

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
