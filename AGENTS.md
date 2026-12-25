# RewindGuard Workspace Rules

## Product Architecture
- RewindGuard is a Secretless AI-Agent Execution Firewall.
- Tool Classification:
  - `NON_REVERSIBLE` (e.g., payment refunds): NEVER offer or execute database row-overwrite rollback. Enforce deterministic pre-execution guardrails, idempotency keys, and audit lineage only.
  - `REVERSIBLE` (future connectors with real inverse APIs, e.g., CRM, tickets, feature flags): Persist before/after snapshots and roll back strictly via explicit inverse handlers.

## Tech Stack & Scope
- Framework: Next.js (App Router) with TypeScript and Tailwind CSS.
- Database: Prisma ORM with local SQLite (`dev.db`) during Phase A; keep schema strictly PostgreSQL-compatible for the upcoming Postgres migration.
- Validation: Use `zod` for all API request/response and policy schemas.

## Hard Architectural Invariants
1. Deterministic Guardrails Only: The proxy path (`/api/proxy/*`) MUST NEVER call an LLM. All budget caps, rate limits, and rules must execute deterministically in TypeScript.
2. Strict HTTP & Secret Boundary: `/api/proxy/*` MUST communicate with upstream targets over real HTTP (`fetch`) using server-only upstream credentials (`UPSTREAM_STRIPE_SECRET`). NEVER import target service modules (`src/lib/mock-stripe/*`) or query `MockTransaction` directly inside `/api/proxy/*`.
3. Partial-Refund Ledger: Payment refunds must track cumulative `refundedCents` and append-only `MockRefund` records—never flip a refunded transaction back to `PAID`.
4. Quarantine Rollbacks: Only actions explicitly marked `REVERSIBLE` may invoke `src/lib/snapshot/*` rollback functions. Reject rollback attempts on `NON_REVERSIBLE` actions.
5. No Real Secrets: Never hardcode live API keys. Use `.env.local` for local sandbox secrets and document keys in `.env.example`.

## Directory Boundaries
- `src/lib/policy/` — pure deterministic rule evaluation & circuit breaker logic
- `src/lib/snapshot/` — snapshot lineage & rollback engine (quarantined to `REVERSIBLE` actions only)
- `src/lib/mock-stripe/` — isolated mock payment provider service (target-side only; never imported by proxy routes)
- `src/app/api/mock-stripe/` — authenticated mock payment provider HTTP endpoints
- `src/app/api/proxy/` — RewindGuard secretless HTTP proxy endpoints
- `src/app/` & `src/components/` — Execution Firewall dashboard, audit log, and simulator UI

## Self-Verification Before Finishing Any Task
- Run `npm run typecheck` (or `npx tsc --noEmit`) and fix all TypeScript errors.
- Run `npm test` and confirm all unit/integration tests pass.
- Run `npm run lint` and confirm zero lint errors before reporting completion.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->