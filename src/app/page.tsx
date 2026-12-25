import { prisma } from "@/lib/db";
import { DashboardClient } from "@/components/DashboardClient";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [rule, transactions, logs] = await Promise.all([
    prisma.policyRule.findFirst({ where: { active: true } }),
    prisma.mockTransaction.findMany({ orderBy: { amountCents: "asc" } }),
    prisma.actionLog.findMany({
      orderBy: { createdAt: "desc" },
      include: { snapshots: true },
      take: 100,
    }),
  ]);

  return (
    <DashboardClient
      initialRule={rule}
      initialTransactions={transactions.map((txn) => ({
        id: txn.id,
        customerEmail: txn.customerEmail,
        amountCents: txn.amountCents,
        status: txn.status,
        updatedAt: txn.updatedAt.toISOString(),
      }))}
      initialLogs={logs.map((log) => ({
        id: log.id,
        agentId: log.agentId,
        endpoint: log.endpoint,
        payloadJson: log.payloadJson,
        decision: log.decision,
        reason: log.reason,
        rolledBack: log.rolledBack,
        createdAt: log.createdAt.toISOString(),
        snapshots: log.snapshots,
      }))}
    />
  );
}
