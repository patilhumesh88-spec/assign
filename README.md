# RewindGuard (Milestone 1 MVP)

A deterministic AI-agent proxy with pre-mutation state snapshots, a mock refund target API, and a live one-page dashboard to simulate rogue agent runs and trigger one-click rollbacks.

## Tech Stack

- **Framework**: Next.js (App Router, TypeScript, Tailwind CSS)
- **Database**: Prisma ORM with local SQLite (`file:./dev.db`, PostgreSQL-compatible schema)
- **Validation**: `zod`
- **Testing**: `vitest`

## Local Setup

```bash
npm install
cp .env.example .env
cp .env.example .env.local
npx prisma db push
npm run db:seed
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to use the dashboard.

## Verification Commands

```bash
npm run typecheck
npm test
npm run lint
npm run build
```

## Key Modules

- `src/lib/policy/` — Pure deterministic refund cap & 60s loop circuit breaker evaluation
- `src/lib/snapshot/` — Pre-mutation `beforeStateJson` snapshot persistence & single/batch rollback services
- `src/app/api/mock-stripe/refund/route.ts` — Mock refund target endpoint
- `src/app/api/proxy/refund/route.ts` — Deterministic guardrail proxy (`200`, `403`, `429`)
- `src/app/api/rollback/[actionLogId]/route.ts` & `src/app/api/rollback/batch/route.ts` — One-click & batch agent rollbacks
- `src/app/page.tsx` & `src/components/DashboardClient.tsx` — Audit log, simulation panel, and live transactions dashboard
