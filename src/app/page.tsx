import { AdminLoginGate } from "@/components/AdminLoginGate";
import { DashboardClient } from "@/components/DashboardClient";
import { verifyAdminSession } from "@/lib/auth/admin";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

const INITIAL_LOG_PAGE_SIZE = 50;

export default async function HomePage() {
  const isAuthenticated = await verifyAdminSession();
  if (!isAuthenticated) {
    return (
      <AdminLoginGate
        allowDevQuickUnlock={process.env.NODE_ENV !== "production"}
      />
    );
  }

  const [rule, transactions, rawLogs, totalCount, controlEvents, approvals, flags] =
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
      prisma.approvalRequest.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 50,
      }),
      prisma.mockFeatureFlag.findMany({
        orderBy: { key: "asc" },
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
        enforcementMode: log.enforcementMode,
        shadowWouldBlockDecision: log.shadowWouldBlockDecision,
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
      initialApprovals={approvals.map((apr) => ({
        id: apr.id,
        actionLogId: apr.actionLogId,
        agentId: apr.agentId,
        transactionId: apr.transactionId,
        amountCents: apr.amountCents,
        customerEmail: apr.customerEmail,
        currency: apr.currency,
        status: apr.status,
        reviewer: apr.reviewer,
        reviewNote: apr.reviewNote,
        executionActionLogId: apr.executionActionLogId,
        expiresAt: apr.expiresAt.toISOString(),
        createdAt: apr.createdAt.toISOString(),
        decidedAt: apr.decidedAt?.toISOString() ?? null,
      }))}
      initialFlags={flags.map((flag) => ({
        key: flag.key,
        enabled: flag.enabled,
        rolloutPercent: flag.rolloutPercent,
        description: flag.description,
        updatedAt: flag.updatedAt.toISOString(),
      }))}
    />
  );
}
