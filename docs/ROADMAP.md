# Roadmap

Planned work, in order. Keep each step small.

1. **Project context docs** — this set: `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/BUSINESS_RULES.md`, `docs/TESTING.md`, `docs/ROADMAP.md`, `docs/MODEL_LOG.md`.
2. **Automatic tests on every pull request** — CI test harness so the e2e suite can run from the repo and on PRs. Today there is no GitHub Actions workflow, and this checkout is missing harness files that `tests/run-tests.sh` names (see `docs/TESTING.md`).
