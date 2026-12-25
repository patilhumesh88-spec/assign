import { AdminLoginGate } from "@/components/AdminLoginGate";
import { DashboardClient } from "@/components/DashboardClient";
import { getExpectedAdminSecret, verifyAdminSession } from "@/lib/auth/admin";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

const INITIAL_LOG_PAGE_SIZE = 50;

export default async function HomePage() {
  const isAuthenticated = await verifyAdminSession();
  if (!isAuthenticated) {
    const devSecretHint =
      process.env.NODE_ENV !== "production"
        ? (getExpectedAdminSecret() ?? undefined)
        : undefined;
    return <AdminLoginGate devSecretHint={devSecretHint} />;
  }

  const [rule, transactions, rawLogs, totalCount, controlEvents] =
    await Promise.all([
      prisma.policyRule.findFirst({
        where: { active: true },
        orderBy: { id: "asc" },
      }),
      prisma.mockTransaction.findMany({
        orderBy: { amountCents: "asc" },
        include: {
          refunds: {
            orderBy: { createdAt: "desc" },
          },
        },
      }),
      prisma.actionLog.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { snapshots: true },
        take: INITIAL_LOG_PAGE_SIZE + 1,
      }),
      prisma.actionLog.count(),
      prisma.controlPlaneAudit.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 50,
      }),
    ]);

  const hasMore = rawLogs.length > INITIAL_LOG_PAGE_SIZE;
  const logs = hasMore ? rawLogs.slice(0, INITIAL_LOG_PAGE_SIZE) : rawLogs;
  const nextCursor = hasMore ? (logs[logs.length - 1]?.id ?? null) : null;

  return (
    <DashboardClient
      initialRule={
        rule
          ? {
              ...rule,
              updatedAt: rule.updatedAt.toISOString(),
            }
          : null
      }
      initialTransactions={transactions.map((txn) => ({
        id: txn.id,
        customerEmail: txn.customerEmail,
        amountCents: txn.amountCents,
        currency: txn.currency,
        refundedCents: txn.refundedCents,
        status: txn.status,
        updatedAt: txn.updatedAt.toISOString(),
        refunds: txn.refunds.map((r) => ({
          id: r.id,
          transactionId: r.transactionId,
          amountCents: r.amountCents,
          idempotencyKey: r.idempotencyKey,
          createdAt: r.createdAt.toISOString(),
        })),
      }))}
      initialLogs={logs.map((log) => ({
        id: log.id,
        agentId: log.agentId,
        endpoint: log.endpoint,
        payloadJson: log.payloadJson,
        amountCents: log.amountCents,
        decision: log.decision,
        reason: log.reason,
        reversibility: log.reversibility,
        idempotencyKey: log.idempotencyKey,
        clientIdempotencyKey: log.clientIdempotencyKey,
        httpStatus: log.httpStatus,
        upstreamStatus: log.upstreamStatus,
        upstreamRefundId: log.upstreamRefundId,
        rolledBack: log.rolledBack,
        createdAt: log.createdAt.toISOString(),
        snapshots: log.snapshots,
      }))}
      initialNextCursor={nextCursor}
      initialTotalCount={totalCount}
      initialControlEvents={controlEvents.map((ev) => ({
        id: ev.id,
        actor: ev.actor,
        eventType: ev.eventType,
        detailsJson: ev.detailsJson,
        createdAt: ev.createdAt.toISOString(),
      }))}
    />
  );
}
