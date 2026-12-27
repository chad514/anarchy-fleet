# Roadmap

Planned work, in order. Keep each step small.

1. **Project context docs** — this set: `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/BUSINESS_RULES.md`, `docs/TESTING.md`, `docs/ROADMAP.md`, `docs/MODEL_LOG.md`.
2. **Automatic tests on every pull request** — `npm test` runs the suite from the repo. GitHub Actions runs SQL tests plus a stable e2e subset on pull requests. Known flakes stay quarantined (see `docs/TESTING.md`).
