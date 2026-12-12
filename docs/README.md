# LearnLens — Docs

This folder holds the project documentation. Each file covers a distinct concern:

| File | Description |
| --- | --- |
| `SECURITY.md` | Security design: secrets handling, fixed vulnerabilities, verified controls (auth, RLS, rate limits, CORS, CSP). |
| `QA_REPORT.md` | End-to-end QA report: environments, timings, test results across viewports. |
| `DEMO_SCRIPT.md` | 5-minute demo script with a click-by-click flow and key talking points. |
| `README.md` (root) | Product overview, features, setup, tech stack, getting started, security, and deployment. |

Migrations live in `supabase/migrations/` and are applied in file-name (timestamp) order; see the root `README.md` "Getting started" section for the ordered list.

Helper scripts live in `scripts/`:
- `scripts/secret-check.sh` — pre-commit secret scan (install as `.git/hooks/pre-commit`).
- `scripts/seed.sql` — demo seed script for a demo Supabase user.
