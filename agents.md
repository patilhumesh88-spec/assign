# RewindGuard Workspace Rules

## Tech Stack & Scope
- Framework: Next.js (App Router) with TypeScript and Tailwind CSS.
- Database: Prisma ORM with local SQLite (`dev.db`) for Milestone 1; keep schema PostgreSQL-compatible.
- Validation: Use `zod` for all API request/response and policy schemas.

## Hard Architectural Invariants
1. Deterministic Guardrails Only: The proxy path (`/api/proxy/*`) MUST NEVER call an LLM. All budget caps, rate limits, and rules must execute deterministically in TypeScript.
2. Snapshot Before Mutate: Every write request passing through the proxy must persist a `before_state` JSON snapshot in the database before mutating target state.
3. No Real Secrets: Never hardcode live API keys. Use `.env.local` for local config and mock endpoints for Milestone 1 testing.

## Directory Boundaries
- `src/lib/policy/` — deterministic rule evaluation & circuit breaker logic
- `src/lib/snapshot/` — pre-mutation snapshot & rollback logic
- `src/app/api/mock-stripe/` — local mock target API (refunds & transactions)
- `src/app/api/proxy/` — RewindGuard proxy endpoint
- `src/app/` — Audit Log & One-Click Rollback dashboard

## Self-Verification Before Finishing Any Task
- Run `npm run typecheck` (or `npx tsc --noEmit`) and fix all TypeScript errors.
- Run `npm test` and confirm all unit tests pass before reporting completion.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
