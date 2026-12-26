import {
  executeUpstreamRefundHttp,
  getServerUpstreamSecret,
  resolveUpstreamBaseUrl,
} from "@/lib/connectors/stripe-http";
import { prisma } from "@/lib/db";
import { serializeAgentEvaluation } from "@/lib/snapshot/service";
import { ControlPlaneError } from "./admin-service";
import type { ApprovalDecisionRequest } from "./schemas";

export async function listApprovalRequests(limit = 50) {
  return prisma.approvalRequest.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  });
}

export async function decideApprovalRequest(params: {
  approvalId: string;
  input: ApprovalDecisionRequest;
  actor: string;
}) {
  const existing = await prisma.approvalRequest.findUnique({
    where: { id: params.approvalId },
  });

  if (!existing) {
    throw new ControlPlaneError(
      404,
      `ApprovalRequest "${params.approvalId}" not found.`
    );
  }

  const now = new Date();
  if (existing.status === "PENDING" && existing.expiresAt <= now) {
    await prisma.approvalRequest.updateMany({
      where: { id: params.approvalId, status: "PENDING" },
      data: {
        status: "EXPIRED",
        decidedAt: now,
        reviewer: params.actor,
        ...(params.input.reviewNote
          ? { reviewNote: params.input.reviewNote }
          : {}),
      },
    });
    throw new ControlPlaneError(409, "Approval request has expired.");
  }

  const claim = await prisma.approvalRequest.updateMany({
    where: {
      id: params.approvalId,
      status: "PENDING",
      expiresAt: { gt: now },
    },
    data: { status: "PROCESSING" },
  });

  if (claim.count === 0) {
    const latest = await prisma.approvalRequest.findUnique({
      where: { id: params.approvalId },
    });
    if (
      latest &&
      latest.status === "PENDING" &&
      latest.expiresAt <= new Date()
    ) {
      await prisma.approvalRequest.updateMany({
        where: { id: params.approvalId, status: "PENDING" },
        data: {
          status: "EXPIRED",
          decidedAt: new Date(),
          reviewer: params.actor,
        },
      });
      throw new ControlPlaneError(409, "Approval request has expired.");
    }
    throw new ControlPlaneError(
      409,
      `ApprovalRequest "${params.approvalId}" is already ${latest?.status ?? "processed"}.`
    );
  }

  if (params.input.action === "REJECT") {
    const decidedAt = new Date();
    const rejected = await prisma.$transaction(async (tx) => {
      const approval = await tx.approvalRequest.update({
        where: { id: params.approvalId },
        data: {
          status: "REJECTED",
          reviewer: params.actor,
          reviewNote: params.input.reviewNote ?? null,
          decidedAt,
        },
      });

      const auditEvent = await tx.controlPlaneAudit.create({
        data: {
          actor: params.actor,
          eventType: "APPROVAL_DECIDED",
          detailsJson: JSON.stringify({
            approvalId: approval.id,
            action: "REJECT",
            status: "REJECTED",
            agentId: approval.agentId,
            transactionId: approval.transactionId,
            amountCents: approval.amountCents,
            reviewNote: params.input.reviewNote ?? null,
          }),
        },
      });

      return { approval, auditEvent };
    });

    return {
      ok: true as const,
      approval: rejected.approval,
      executionLog: null,
      auditEvent: rejected.auditEvent,
    };
  }

  return serializeAgentEvaluation(existing.agentId, async () => {
    const upstreamSecret = getServerUpstreamSecret();
    const upstreamBaseUrl = resolveUpstreamBaseUrl();

    if (!upstreamSecret || !upstreamBaseUrl) {
      await prisma.approvalRequest.updateMany({
        where: { id: params.approvalId, status: "PROCESSING" },
        data: { status: "PENDING" },
      });
      throw new ControlPlaneError(
        500,
        "Server configuration error: upstream payment service settings missing."
      );
    }

    const [activeRule, agentKey] = await Promise.all([
      prisma.policyRule.findFirst({
        where: { active: true },
        orderBy: { id: "asc" },
      }),
      prisma.agentKey.findUnique({
        where: { agentId: existing.agentId },
        select: { active: true, killed: true },
      }),
    ]);

    if (
      !activeRule?.active ||
      activeRule.globalKillSwitch ||
      !agentKey?.active ||
      agentKey.killed
    ) {
      await prisma.approvalRequest.updateMany({
        where: { id: params.approvalId, status: "PROCESSING" },
        data: { status: "PENDING" },
      });
      throw new ControlPlaneError(
        409,
        "Execution blocked by active kill switch or inactive agent key; approval returned to PENDING."
      );
    }

    const upstreamResult = await executeUpstreamRefundHttp({
      upstreamBaseUrl,
      upstreamSecret,
      transactionId: existing.transactionId,
      amountCents: existing.amountCents,
      idempotencyKey: `approval:${existing.id}`,
    });

    const payloadJson = JSON.stringify({
      agentId: existing.agentId,
      transactionId: existing.transactionId,
      amountCents: existing.amountCents,
      customerEmail: existing.customerEmail,
      currency: existing.currency,
      approvalId: existing.id,
    });

    if (upstreamResult.ok) {
      const responseBody = {
        allowed: true,
        decision: "APPROVED_EXECUTED",
        approvalId: existing.id,
        refund: upstreamResult.refund,
        transaction: upstreamResult.transaction,
        idempotentReplay: upstreamResult.idempotentReplay,
      };
      const reason = `Human operator (${params.actor}) approved escalation ${existing.id}${params.input.reviewNote ? `: ${params.input.reviewNote}` : ""}.`;
      const decidedAt = new Date();

      const completed = await prisma.$transaction(async (tx) => {
        const executionLog = await tx.actionLog.create({
          data: {
            agentId: existing.agentId,
            endpoint: "/api/proxy/refund",
            payloadJson,
            amountCents: existing.amountCents,
            decision: "APPROVED_EXECUTED",
            reason,
            enforcementMode: "ENFORCE",
            shadowWouldBlockDecision: null,
            reversibility: "NON_REVERSIBLE",
            idempotencyKey: `approval:${existing.id}`,
            clientIdempotencyKey: `approval:${existing.id}`,
            httpStatus: 200,
            upstreamStatus: upstreamResult.upstreamStatus,
            upstreamRefundId: upstreamResult.refund.id,
            responseJson: JSON.stringify(responseBody),
            rolledBack: false,
          },
        });

        const approval = await tx.approvalRequest.update({
          where: { id: existing.id },
          data: {
            status: "APPROVED",
            reviewer: params.actor,
            reviewNote: params.input.reviewNote ?? null,
            decidedAt,
            executionActionLogId: executionLog.id,
          },
        });

        const auditEvent = await tx.controlPlaneAudit.create({
          data: {
            actor: params.actor,
            eventType: "APPROVAL_DECIDED",
            detailsJson: JSON.stringify({
              approvalId: approval.id,
              action: "APPROVE",
              status: "APPROVED",
              executionActionLogId: executionLog.id,
              upstreamRefundId: upstreamResult.refund.id,
              agentId: approval.agentId,
              transactionId: approval.transactionId,
              amountCents: approval.amountCents,
              reviewNote: params.input.reviewNote ?? null,
            }),
          },
        });

        return { approval, executionLog, auditEvent };
      });

      return {
        ok: true as const,
        approval: completed.approval,
        executionLog: completed.executionLog,
        auditEvent: completed.auditEvent,
        refund: upstreamResult.refund,
        transaction: upstreamResult.transaction,
      };
    }

    const decidedAt = new Date();
    const failed = await prisma.$transaction(async (tx) => {
      const executionLog = await tx.actionLog.create({
        data: {
          agentId: existing.agentId,
          endpoint: "/api/proxy/refund",
          payloadJson,
          amountCents: existing.amountCents,
          decision: upstreamResult.decision,
          reason: `Approval ${existing.id} execution failed: ${upstreamResult.internalReason}`,
          enforcementMode: "ENFORCE",
          shadowWouldBlockDecision: null,
          reversibility: "NON_REVERSIBLE",
          idempotencyKey: null,
          clientIdempotencyKey: `approval:${existing.id}`,
          httpStatus: upstreamResult.httpStatus,
          upstreamStatus: upstreamResult.upstreamStatus,
          upstreamRefundId: null,
          responseJson: JSON.stringify({ error: upstreamResult.publicReason }),
          rolledBack: false,
        },
      });

      const approval = await tx.approvalRequest.update({
        where: { id: existing.id },
        data: {
          status: "EXECUTION_FAILED",
          reviewer: params.actor,
          reviewNote:
            params.input.reviewNote ?? upstreamResult.internalReason,
          decidedAt,
          executionActionLogId: executionLog.id,
        },
      });

      const auditEvent = await tx.controlPlaneAudit.create({
        data: {
          actor: params.actor,
          eventType: "APPROVAL_DECIDED",
          detailsJson: JSON.stringify({
            approvalId: approval.id,
            action: "APPROVE",
            status: "EXECUTION_FAILED",
            executionActionLogId: executionLog.id,
            error: upstreamResult.internalReason,
            agentId: approval.agentId,
            transactionId: approval.transactionId,
            amountCents: approval.amountCents,
          }),
        },
      });

      return { approval, executionLog, auditEvent };
    });

    return {
      ok: false as const,
      statusCode: upstreamResult.httpStatus,
      error: upstreamResult.internalReason,
      approval: failed.approval,
      executionLog: failed.executionLog,
      auditEvent: failed.auditEvent,
    };
  });
}
