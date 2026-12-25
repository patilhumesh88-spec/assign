import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { executeMockRefund } from "@/lib/mock-stripe/service";
import {
  evaluateRefundPolicy,
  RATE_LIMIT_WINDOW_MS,
} from "@/lib/policy/evaluator";
import { ProxyRefundRequestSchema } from "@/lib/snapshot/schemas";
import {
  finalizeAfterSnapshot,
  persistPreMutationSnapshot,
  serializeAgentEvaluation,
} from "@/lib/snapshot/service";

export const dynamic = "force-dynamic";

const ENDPOINT_LABEL = "/api/proxy/refund";

export async function POST(request: Request) {
  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = ProxyRefundRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const { agentId, transactionId, amountCents } = parsed.data;
  const payloadJson = JSON.stringify({ agentId, transactionId, amountCents });

  return serializeAgentEvaluation(agentId, async () => {
    const now = new Date();
    const windowStart = new Date(now.getTime() - RATE_LIMIT_WINDOW_MS);

    const [activeRule, recentLogs] = await Promise.all([
      prisma.policyRule.findFirst({ where: { active: true } }),
      prisma.actionLog.findMany({
        where: {
          agentId,
          createdAt: { gte: windowStart },
        },
        select: { createdAt: true },
      }),
    ]);

    const evaluation = evaluateRefundPolicy({
      agentId,
      amountCents,
      rule: activeRule,
      recentActionTimestamps: recentLogs.map((row) => row.createdAt),
      now,
    });

    if (!evaluation.allowed) {
      const actionLog = await prisma.actionLog.create({
        data: {
          agentId,
          endpoint: ENDPOINT_LABEL,
          payloadJson,
          decision: evaluation.decision,
          reason: evaluation.reason,
          rolledBack: false,
        },
        include: { snapshots: true },
      });

      const status = evaluation.decision === "BLOCKED_LOOP" ? 429 : 403;
      return NextResponse.json(
        {
          allowed: false,
          decision: evaluation.decision,
          reason: evaluation.reason,
          actionLog,
        },
        { status }
      );
    }

    const beforeTransaction = await prisma.mockTransaction.findUnique({
      where: { id: transactionId },
    });

    if (!beforeTransaction) {
      return NextResponse.json(
        { error: `MockTransaction "${transactionId}" not found` },
        { status: 404 }
      );
    }

    // Invariant: Persist beforeStateJson snapshot before mutating target state.
    const { actionLog, snapshot } = await persistPreMutationSnapshot({
      agentId,
      endpoint: ENDPOINT_LABEL,
      payloadJson,
      reason: evaluation.reason,
      beforeTransaction,
    });

    const afterTransaction = await executeMockRefund({
      transactionId,
      amountCents,
    });

    if (!afterTransaction) {
      return NextResponse.json(
        { error: `MockTransaction "${transactionId}" disappeared before refund` },
        { status: 404 }
      );
    }

    const finalizedSnapshot = await finalizeAfterSnapshot(
      snapshot.id,
      afterTransaction
    );

    const completeLog = await prisma.actionLog.findUnique({
      where: { id: actionLog.id },
      include: { snapshots: true },
    });

    return NextResponse.json(
      {
        allowed: true,
        decision: evaluation.decision,
        reason: evaluation.reason,
        actionLog: completeLog ?? { ...actionLog, snapshots: [finalizedSnapshot] },
        snapshot: finalizedSnapshot,
        transaction: afterTransaction,
      },
      { status: 200 }
    );
  });
}
