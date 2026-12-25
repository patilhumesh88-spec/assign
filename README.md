# RewindGuard — Secretless AI-Agent Execution Firewall

RewindGuard is a deterministic, secretless HTTP execution firewall for AI agents. It authenticates callers with agent API keys, enforces zero-LLM per-call caps, rolling spend budgets, rate limits, kill switches, and resource ownership preconditions, communicates with upstream targets strictly over authenticated HTTP with `Idempotency-Key` guarantees, and maintains an append-only audit trail.

## Tech Stack

- **Framework**: Next.js (App Router, TypeScript, Tailwind CSS)
- **Database**: Prisma ORM with SQLite (`file:./dev.db`, PostgreSQL-compatible schema)
- **Validation**: `zod`
- **Testing**: `vitest`

## Local Setup

```bash
npm install
cp .env.example .env.local
# Ensure DATABASE_URL="file:./dev.db" is also in .env for Prisma CLI
npx prisma db push
npm run db:seed
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to operate the Execution Firewall dashboard.

### Local Sandbox Credentials (`.env.example` / `.env.local`)

- `UPSTREAM_STRIPE_SECRET`: Server-only Bearer secret guarding `/api/mock-stripe/*`
- `ADMIN_API_SECRET`: Bearer / `x-admin-secret` token guarding `PATCH /api/policy`, `POST /api/kill-switch`, and `/api/rollback/*`
- `UPSTREAM_STRIPE_BASE_URL`: Explicit upstream target base URL (required in production; defaults to `http://127.0.0.1:3000` in dev/test)
- Seeded dev `AgentKey` tokens:
  - `support-agent-01` → `rg_agent_support_01`
  - `rogue-agent-01` → `rg_agent_rogue_01`
  - `rogue-loop-01` → `rg_agent_loop_01`

## Verification Commands

```bash
npm run typecheck
npm test
npm run lint
npm run build
```

## Architecture & Modules

- `AGENTS.md` — Hard architectural invariants and directory boundaries
- `src/lib/auth/` — SHA-256 `AgentKey` authentication & timing-safe admin auth
- `src/lib/policy/` — Pure deterministic policy evaluator (kill switches, loop breaker, cap, rolling spend, threshold redaction) and audited control-plane mutations
- `src/lib/mock-stripe/` — Isolated payment target ledger tracking `refundedCents` and append-only `MockRefund` records
- `src/lib/snapshot/` — Snapshot & drift-checked rollback engine strictly quarantined to `REVERSIBLE` connectors
- `src/app/api/proxy/refund/route.ts` — Secretless HTTP firewall proxy with ownership preconditions, split terminal/transient idempotency, and redacted agent responses
- `src/app/api/kill-switch/route.ts` — Admin-protected global and per-agent emergency kill switch
- `src/components/` — Modular Execution Firewall UI (`PolicyConfigBar`, `RogueSimulator`, `AuditLogTable`, `TransactionsTable`, `DashboardClient`)
