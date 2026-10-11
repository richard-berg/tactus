# Tactus

FOSS (AGPL) ensemble-management app: the "lichess to ChoirGenius's chess.com". **Tactus** is the product name, chosen 2026-10-10 and close to final. It replaced the codename `ensemble`, which is taken in this niche (see competitor-landscape.md). It is intended to replace Cantori New York's current stack: ChoirGenius, Monday.com boards, and the Python/Azure Functions automation in `../cantori-attendance` and `../MondaySync`.

## Status
- Product requirements interview: **done** (2026-10-10).
- Technical phase (stack, hosting, email provider, scope staging vs. the Sept 2027 deadline): **next**.

## Read first
- [docs/product-requirements.md](docs/product-requirements.md) covers decisions, scope, differentiators, and **open design gaps**.
- [docs/competitor-landscape.md](docs/competitor-landscape.md) has the feature matrix and takeaways for ChoirGenius, Chorus Connection, HarmonySite, Choir Concierge, and Choirmate.
- [docs/harmonysite-teardown.md](docs/harmonysite-teardown.md) is the idea backlog harvested from HarmonySite's demo, tagged by scope, with a barbershop pack and UX anti-patterns. Several items are tagged **[new]** and still need a decision.
- [docs/incumbent-internals.md](docs/incumbent-internals.md) is a hands-on teardown of ChoirGenius and Chorus Connection admin/member UX, covering multi-tenancy designs, data models, and implications for our design.
- [docs/current-stack.md](docs/current-stack.md) inventories what Cantori uses today. It informs the importers and migration.

Treat the "Up-front architecture decisions" in the requirements doc as settled unless the user reopens them.
