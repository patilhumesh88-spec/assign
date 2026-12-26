# RewindGuard Workspace Rules

## Product Architecture
- RewindGuard is a Secretless AI-Agent Execution Firewall (Phase C3 complete on SQLite; ready for Postgres migration).
- Enforcement Modes:
  - `ENFORCE` (default): Blocks out-of-policy calls locally before upstream execution (`BLOCKED_POLICY` above `hardBlockRefundCents`), and escalates mid-tier refunds (`maxRefundCents < amountCents <= hardBlockRefundCents`) with HTTP `202 PENDING_APPROVAL` and `do_not_retry: true` after ownership verification.
  - `SHADOW`: Allows policy-cap, escalation (`PENDING_APPROVAL`), rolling-budget, and standard rate-limit triggers to execute upstream while recording `SHADOW_WOULD_BLOCK` and `shadowWouldBlockDecision` internally (`ActionLog`). Agent-facing HTTP `200` responses always report standard `decision: "ALLOWED"` unless `REWINDGUARD_DEBUG_HEADERS === "true"`. Auth (`401`), kill switches (`BLOCKED_KILL_SWITCH`), anti-enumeration bursts (`burstExceeded`), invalid/inactive rules, and ownership preconditions (`BLOCKED_OWNERSHIP`) remain hard-enforced in ALL modes.
- Tool Classification:
  - `NON_REVERSIBLE` (e.g., payment refunds): NEVER offer or execute database row-overwrite rollback. Enforce deterministic pre-execution guardrails, idempotency keys, ownership preconditions, non-retryable human approvals, and append-only audit lineage.
  - `REVERSIBLE` (`ConnectorAdapter` targets with real inverse HTTP APIs, e.g., `featureFlagAdapter` for `MockFeatureFlag`): Persist before/after snapshots and compensate over HTTP outside Prisma `$transaction` locks with live drift detection (`409` on drift) and per-item batch isolation.

## Tech Stack & Scope
- Framework: Next.js (App Router) with TypeScript and Tailwind CSS.
- Database: Prisma ORM with local SQLite (`dev.db`) during Phase A/B; keep schema strictly PostgreSQL-compatible for Phase C.
- Validation: Use `zod` for all API request/response, session, and policy schemas.

## Hard Architectural Invariants
1. Deterministic Guardrails Only: The proxy path (`/api/proxy/*`) MUST NEVER call an LLM. Kill switches, anti-enumeration burst limits, per-call caps, rolling spend budgets, Shadow Mode evaluation, and ownership preconditions must execute deterministically in TypeScript.
2. Strict HTTP & Secret Boundary: `/api/proxy/*`, `src/lib/connectors/*`, and `src/lib/policy/approval-service.ts` MUST communicate with upstream targets over real HTTP (`fetch`) using explicit `UPSTREAM_STRIPE_BASE_URL` / `UPSTREAM_FLAGS_BASE_URL` (no `request.url` SSRF) and server-only `UPSTREAM_STRIPE_SECRET` / `UPSTREAM_FLAGS_SECRET`. NEVER import target service modules (`src/lib/mock-stripe/*` or `src/lib/mock-flags/*`) or query `MockTransaction` / `MockFeatureFlag` directly inside `/api/proxy/*` or `src/lib/connectors/*`.
3. Partial-Refund & Approval Lineage: Payment refunds track cumulative `refundedCents` and append-only `MockRefund` records (never flip a refunded transaction back to `PAID`). Approved escalations claim `ApprovalRequest` (`PENDING -> PROCESSING -> APPROVED`) atomically outside HTTP calls and record a dedicated `APPROVED_EXECUTED` `ActionLog`.
4. Quarantine Rollbacks: Only actions explicitly marked `REVERSIBLE` may invoke `src/lib/snapshot/*` rollback functions. Reject rollback attempts on `NON_REVERSIBLE` actions, and never hold a `prisma.$transaction` open across remote HTTP compensation calls.
5. Authenticated Control Plane & Read APIs:
   - Proxy callers authenticate exclusively via SHA-256 hashed `AgentKey` Bearer tokens (`src/lib/auth/agent.ts`); ignore body-supplied `agentId` and redact threshold numbers and `SHADOW` observe-only status from agent-facing responses.
   - Control-plane mutations (`PATCH /api/policy`, `POST /api/kill-switch`, `POST /api/approvals/[id]/decision`, `POST /api/rollback/*`) require timing-safe `ADMIN_API_SECRET` header authentication (`verifyAdminAuth`) and write append-only `ControlPlaneAudit` records.
   - Dashboard read APIs (`/api/policy`, `/api/logs`, `/api/transactions`, `/api/approvals`, `/api/flags`), policy replay (`POST /api/policy/replay`), dev simulators (`/api/demo/simulate`, `/api/demo/simulate-flag`), Server Actions (`src/app/actions.ts`), and SSR pages (`src/app/page.tsx`) require either valid `ADMIN_API_SECRET` headers or an HMAC-SHA256 signed `HttpOnly` `rg_admin_session` cookie (`verifyAdminSession` / `verifyAdminAuthOrSession`).
6. No Real Secrets: Never hardcode live API keys or embed `ADMIN_API_SECRET` in production client bundles or RSC HTML payloads (`AdminLoginGate` uses dev-only `{ devQuickUnlock: true }`). Use `.env.local` for local sandbox secrets and document keys in `.env.example`.

## Directory Boundaries
- `src/lib/auth/` — SHA-256 `AgentKey` verification, `ADMIN_API_SECRET` verification, and HMAC-SHA256 `rg_admin_session` helpers
- `src/lib/policy/` — pure deterministic rule evaluation, Shadow Mode rules, bounded historical policy replay engine (`replay.ts`), single-flight `ApprovalRequest` resolution (`approval-service.ts`), anti-enumeration burst breaker, and audited control-plane mutations
- `src/lib/connectors/` — typed HTTP `ConnectorAdapter` implementations and shared upstream HTTP clients (isolated from target service modules)
- `src/lib/snapshot/` — snapshot lineage & HTTP/DB compensation rollback engine (quarantined to `REVERSIBLE` actions only)
- `src/lib/mock-stripe/` & `src/lib/mock-flags/` — isolated mock payment and feature-flag target services (never imported by proxy or connector routes)
- `src/app/api/mock-stripe/` & `src/app/api/mock-flags/` — authenticated mock upstream HTTP endpoints
- `src/app/api/proxy/` — RewindGuard secretless HTTP proxy endpoints (`/api/proxy/refund`, `/api/proxy/flags/[key]`)
- `src/app/api/approvals/`, `src/app/api/flags/`, `src/app/api/admin/session/`, & `src/app/api/kill-switch/` — operator approval queue, target flag read API, admin session unlock/lock, and kill-switch endpoints
- `src/app/` & `src/components/` — Session-gated Execution Firewall dashboard, approval queue, replay preview, audit log, and dev simulator UI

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
