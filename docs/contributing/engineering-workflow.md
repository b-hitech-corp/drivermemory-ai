# Engineering workflow

One tracked ticket, one branch, small commits. Branch naming: feature/DRM-NNN-short-description. Commit format: [DRM-NNN] type: imperative summary. Read AGENTS.md and CLAUDE.md first. Plan before editing and reuse existing implementation.

Setup in an activated virtual environment: make setup; make hooks. Run make check before review. Run make infra-build for CDK changes. These commands are local only; no deployment is implied. Never bypass hooks. Review PRs with scope, test evidence, manual steps, rollback and outstanding blockers. Human approval is required for production or IAM changes.

The initial hook set is deliberately minimal. Follow-up work: validate hooks and CI, add security/dependency scans and linting with a baseline, add read-only health commands and approval-gated infrastructure previews. Do not claim these follow-ups are implemented. Maintain independent project documentation and update it alongside code.
