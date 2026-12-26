import { randomUUID } from "node:crypto";
import type { ActionLog, StateSnapshot } from "@prisma/client";
import { NextResponse } from "next/server";
import { verifyAgentKey } from "@/lib/auth/agent";
import {
  executeUpstreamRefundHttp,
  fetchUpstreamTransactionMetaHttp,
  getServerUpstreamSecret,
  resolveUpstreamBaseUrl,
} from "@/lib/connectors/stripe-http";
import { prisma } from "@/lib/db";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import {
  evaluateRefundPolicy,
  RATE_LIMIT_WINDOW_MS,
} from "@/lib/policy/evaluator";
import { ProxyRefundRequestSchema } from "@/lib/snapshot/schemas";
import { serializeAgentEvaluation } from "@/lib/snapshot/service";

export const dynamic = "force-dynamic";

const ENDPOINT_LABEL = "/api/proxy/refund";
const APPROVAL_TTL_MS = 30 * 60_000;

const TERMINAL_CACHE_DECISIONS = new Set([
  "ALLOWED",
  "SHADOW_WOULD_BLOCK",
  "PENDING_APPROVAL",
  "TARGET_REJECTED",
  "BLOCKED_POLICY",
]);

function shouldEmitShadowDebugHeader(): boolean {
  return process.env.REWINDGUARD_DEBUG_HEADERS === "true";
}

function buildReplayResponse(
  existingLog: ActionLog & { snapshots: StateSnapshot[] },
  requestPayloadJson: string
) {
  if (existingLog.payloadJson !== requestPayloadJson) {
    return NextResponse.json(
      {
        error: `Idempotency-Key "${existingLog.idempotencyKey}" was already used with a different request payload.`,
      },
      { status: 409 }
    );
  }

  const publicDecision =
    existingLog.decision === "SHADOW_WOULD_BLOCK"
      ? "ALLOWED"
      : existingLog.decision;
  const fallbackReason =
    existingLog.decision === "SHADOW_WOULD_BLOCK" ||
    existingLog.decision === "ALLOWED"
      ? "Approved by RewindGuard execution policy."
      : existingLog.decision === "PENDING_APPROVAL"
        ? "Refund requires human operator approval."
        : "Action blocked by execution policy.";

  let storedPayload: Record<string, unknown> = {
    allowed:
      existingLog.decision === "ALLOWED" ||
      existingLog.decision === "SHADOW_WOULD_BLOCK",
    decision: publicDecision,
    reason: fallbackReason,
  };

  if (existingLog.responseJson) {
    try {
      const parsed: unknown = JSON.parse(existingLog.responseJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        storedPayload = {
          ...(parsed as Record<string, unknown>),
          decision:
            existingLog.decision === "SHADOW_WOULD_BLOCK"
              ? "ALLOWED"
              : (parsed as Record<string, unknown>).decision,
        };
      }
    } catch {
      // Fallback to redacted payload if responseJson cannot be parsed
    }
  }

  const headers: Record<string, string> = { "X-Idempotent-Replay": "true" };
  if (
    existingLog.enforcementMode === "SHADOW" &&
    shouldEmitShadowDebugHeader()
  ) {
    headers["X-RewindGuard-Mode"] = "shadow";
  }
  if (existingLog.decision === "PENDING_APPROVAL") {
    headers["X-RewindGuard-Do-Not-Retry"] = "true";
  }

  return NextResponse.json(
    {
      ...storedPayload,
      actionLogId: existingLog.id,
      agentId: existingLog.agentId,
      idempotentReplay: true,
    },
    {
      status: existingLog.httpStatus,
      headers,
    }
  );
}

async function createAuditAndRespond(params: {
  agentId: string;
  payloadJson: string;
  amountCents: number;
  clientIdempotencyKey: string | null;
  effectiveKey: string;
  decision:
    | "ALLOWED"
    | "SHADOW_WOULD_BLOCK"
    | "PENDING_APPROVAL"
    | "BLOCKED_KILL_SWITCH"
    | "BLOCKED_POLICY"
    | "BLOCKED_LOOP"
    | "BLOCKED_BUDGET"
    | "BLOCKED_OWNERSHIP"
    | "TARGET_REJECTED"
    | "UPSTREAM_ERROR"
    | "UPSTREAM_TIMEOUT";
  internalReason: string;
  publicReason: string;
  enforcementMode: "ENFORCE" | "SHADOW";
  shadowWouldBlockDecision?: string | null;
  httpStatus: number;
  upstreamStatus: number | null;
  upstreamRefundId?: string | null;
  extraPublicBody?: Record<string, unknown>;
  responseHeaders?: Record<string, string>;
}) {
  const isTerminalCacheable = TERMINAL_CACHE_DECISIONS.has(params.decision);
  // Never expose internal SHADOW_WOULD_BLOCK telemetry to calling agents
  const agentFacingDecision =
    params.decision === "SHADOW_WOULD_BLOCK" ? "ALLOWED" : params.decision;
  const responseBody: Record<string, unknown> = {
    allowed:
      params.decision === "ALLOWED" ||
      params.decision === "SHADOW_WOULD_BLOCK",
    decision: agentFacingDecision,
    reason: params.publicReason,
    ...params.extraPublicBody,
  };

  const actionLog = await prisma.actionLog.create({
    data: {
      agentId: params.agentId,
      endpoint: ENDPOINT_LABEL,
      payloadJson: params.payloadJson,
      amountCents: params.amountCents,
      decision: params.decision,
      reason: params.internalReason,
      enforcementMode: params.enforcementMode,
      shadowWouldBlockDecision: params.shadowWouldBlockDecision ?? null,
      reversibility: "NON_REVERSIBLE",
      idempotencyKey: isTerminalCacheable ? params.effectiveKey : null,
      clientIdempotencyKey: params.clientIdempotencyKey,
      httpStatus: params.httpStatus,
      upstreamStatus: params.upstreamStatus,
      upstreamRefundId: params.upstreamRefundId ?? null,
      responseJson: JSON.stringify(responseBody),
      rolledBack: false,
    },
  });

  return NextResponse.json(
    {
      ...responseBody,
      actionLogId: actionLog.id,
      agentId: actionLog.agentId,
    },
    {
      status: params.httpStatus,
      headers: params.responseHeaders,
    }
  );
}

export async function POST(request: Request) {
  const authResult = await verifyAgentKey(request);
  if (!authResult.ok) return authResult.response;
  const { agent } = authResult;

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = ProxyRefundRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const upstreamSecret = getServerUpstreamSecret();
  if (!upstreamSecret) {
    return NextResponse.json(
      { error: "Server configuration error: UPSTREAM_STRIPE_SECRET missing." },
      { status: 500 }
    );
  }

  const upstreamBaseUrl = resolveUpstreamBaseUrl();
  if (!upstreamBaseUrl) {
    return NextResponse.json(
      {
        error:
          "Server configuration error: valid UPSTREAM_STRIPE_BASE_URL is required.",
      },
      { status: 500 }
    );
  }

  const { transactionId, amountCents, customerEmail, currency } = parsed.data;
  const normalizedEmail = customerEmail.toLowerCase();
  const payloadJson = JSON.stringify({
    agentId: agent.agentId,
    transactionId,
    amountCents,
    customerEmail: normalizedEmail,
    currency,
  });

  const clientIdempotencyKey =
    request.headers.get("idempotency-key")?.trim() || null;
  const effectiveKey = clientIdempotencyKey ?? randomUUID();

  const simulatedError =
    process.env.NODE_ENV !== "production"
      ? request.headers.get("x-mock-simulate-error")?.trim() || undefined
      : undefined;

  return serializeAgentEvaluation(agent.agentId, async () => {
    if (clientIdempotencyKey) {
      const existingLog = await prisma.actionLog.findUnique({
        where: {
          agentId_idempotencyKey: {
            agentId: agent.agentId,
            idempotencyKey: clientIdempotencyKey,
          },
        },
        include: { snapshots: true },
      });
      if (existingLog) {
        return buildReplayResponse(existingLog, payloadJson);
      }
    }

    const now = new Date();
    const rateWindowStart = new Date(now.getTime() - RATE_LIMIT_WINDOW_MS);

    const [currentAgent, activeRule, recentRateLogs, totalRequestsInWindow] =
      await Promise.all([
        prisma.agentKey.findUnique({
          where: { id: agent.id },
          select: { active: true, killed: true },
        }),
        prisma.policyRule.findFirst({
          where: { active: true },
          orderBy: { id: "asc" },
        }),
        prisma.actionLog.findMany({
          where: {
            agentId: agent.agentId,
            decision: {
              in: [
                "ALLOWED",
                "SHADOW_WOULD_BLOCK",
                "APPROVED_EXECUTED",
                "UPSTREAM_ERROR",
                "UPSTREAM_TIMEOUT",
              ],
            },
            createdAt: { gte: rateWindowStart },
          },
          select: { createdAt: true },
        }),
        prisma.actionLog.count({
          where: {
            agentId: agent.agentId,
            createdAt: { gte: rateWindowStart },
          },
        }),
      ]);

    if (!currentAgent || !currentAgent.active) {
      return NextResponse.json(
        { error: "Unauthorized: agent API key is inactive." },
        { status: 401 }
      );
    }

    const rollingWindowMinutes = activeRule?.rollingWindowMinutes ?? 60;
    const budgetWindowStart = new Date(
      now.getTime() - rollingWindowMinutes * 60_000
    );

    const rollingSpendAgg = await prisma.actionLog.aggregate({
      _sum: { amountCents: true },
      where: {
        agentId: agent.agentId,
        decision: {
          in: ["ALLOWED", "SHADOW_WOULD_BLOCK", "APPROVED_EXECUTED"],
        },
        createdAt: { gte: budgetWindowStart },
      },
    });

    const evaluation = evaluateRefundPolicy({
      agentId: agent.agentId,
      agentKilled: currentAgent.killed,
      amountCents,
      rule: activeRule,
      recentActionTimestamps: recentRateLogs.map((row) => row.createdAt),
      totalRequestsInWindow,
      recentAllowedSpendCents: rollingSpendAgg._sum.amountCents ?? 0,
      now,
    });

    const enforcementMode: "ENFORCE" | "SHADOW" =
      activeRule?.active && activeRule.enforcementMode === "SHADOW"
        ? "SHADOW"
        : "ENFORCE";
    const isShadowEligibleDecision =
      evaluation.decision === "BLOCKED_POLICY" ||
      evaluation.decision === "PENDING_APPROVAL" ||
      evaluation.decision === "BLOCKED_BUDGET" ||
      (evaluation.decision === "BLOCKED_LOOP" && !evaluation.burstExceeded);
    const shadowedDecision =
      enforcementMode === "SHADOW" &&
      !evaluation.allowed &&
      Boolean(activeRule?.active) &&
      Number.isInteger(amountCents) &&
      amountCents > 0 &&
      isShadowEligibleDecision
        ? evaluation.decision
        : null;

    const isPendingEscalation =
      enforcementMode === "ENFORCE" &&
      evaluation.decision === "PENDING_APPROVAL";

    if (!evaluation.allowed && !shadowedDecision && !isPendingEscalation) {
      const httpStatus = evaluation.decision === "BLOCKED_LOOP" ? 429 : 403;
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: evaluation.decision,
        internalReason: evaluation.internalReason,
        publicReason: evaluation.publicReason,
        enforcementMode,
        shadowWouldBlockDecision: null,
        httpStatus,
        upstreamStatus: null,
      });
    }

    // Verify ownership & currency against upstream target metadata over HTTP
    const metaResult = await fetchUpstreamTransactionMetaHttp({
      upstreamBaseUrl,
      upstreamSecret,
      transactionId,
    });
    if (!metaResult.ok) {
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: metaResult.decision,
        internalReason: metaResult.internalReason,
        publicReason: metaResult.publicReason,
        enforcementMode,
        shadowWouldBlockDecision: shadowedDecision,
        httpStatus: metaResult.httpStatus,
        upstreamStatus: metaResult.upstreamStatus,
      });
    }

    const targetMeta = metaResult.transaction;
    if (
      targetMeta.customerEmail.toLowerCase() !== normalizedEmail ||
      targetMeta.currency.toUpperCase() !== currency
    ) {
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: "BLOCKED_OWNERSHIP",
        internalReason: `Ownership precondition failed on ${transactionId}: expected ${targetMeta.customerEmail} (${targetMeta.currency}), received ${normalizedEmail} (${currency}).`,
        publicReason:
          "Ownership or currency precondition failed for target transaction.",
        enforcementMode,
        shadowWouldBlockDecision: null,
        httpStatus: 403,
        upstreamStatus: null,
      });
    }

    // Pause mid-tier refunds for human approval without calling upstream refund endpoint
    if (isPendingEscalation) {
      const expiresAt = new Date(now.getTime() + APPROVAL_TTL_MS);
      const created = await prisma.$transaction(async (tx) => {
        const actionLog = await tx.actionLog.create({
          data: {
            agentId: agent.agentId,
            endpoint: ENDPOINT_LABEL,
            payloadJson,
            amountCents,
            decision: "PENDING_APPROVAL",
            reason: evaluation.internalReason,
            enforcementMode: "ENFORCE",
            shadowWouldBlockDecision: null,
            reversibility: "NON_REVERSIBLE",
            idempotencyKey: effectiveKey,
            clientIdempotencyKey,
            httpStatus: 202,
            upstreamStatus: null,
            upstreamRefundId: null,
            rolledBack: false,
          },
        });

        const approval = await tx.approvalRequest.create({
          data: {
            actionLogId: actionLog.id,
            agentId: agent.agentId,
            transactionId,
            amountCents,
            customerEmail: normalizedEmail,
            currency,
            status: "PENDING",
            expiresAt,
          },
        });

        const escalationBody = {
          allowed: false,
          decision: "PENDING_APPROVAL",
          status: "PENDING_APPROVAL",
          approvalId: approval.id,
          actionLogId: actionLog.id,
          agentId: actionLog.agentId,
          do_not_retry: true,
          retry_allowed: false,
          agent_instruction:
            "Execution paused for human approval. Do NOT retry this tool call or alter refund amounts; inform the user that approval is pending.",
          reason: evaluation.publicReason,
        };

        await tx.actionLog.update({
          where: { id: actionLog.id },
          data: { responseJson: JSON.stringify(escalationBody) },
        });

        return escalationBody;
      });

      return NextResponse.json(created, {
        status: 202,
        headers: { "X-RewindGuard-Do-Not-Retry": "true" },
      });
    }

    const upstreamResult = await executeUpstreamRefundHttp({
      upstreamBaseUrl,
      upstreamSecret,
      transactionId,
      amountCents,
      idempotencyKey: effectiveKey,
      simulatedError,
    });

    if (!upstreamResult.ok) {
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: upstreamResult.decision,
        internalReason: upstreamResult.internalReason,
        publicReason: upstreamResult.publicReason,
        enforcementMode,
        shadowWouldBlockDecision: shadowedDecision,
        httpStatus: upstreamResult.httpStatus,
        upstreamStatus: upstreamResult.upstreamStatus,
        extraPublicBody: upstreamResult.targetError
          ? { error: upstreamResult.targetError }
          : undefined,
      });
    }

    const shadowHeaders =
      enforcementMode === "SHADOW" && shouldEmitShadowDebugHeader()
        ? { "X-RewindGuard-Mode": "shadow" }
        : undefined;

    if (shadowedDecision) {
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: "SHADOW_WOULD_BLOCK",
        internalReason: `[SHADOW] ${evaluation.internalReason}`,
        publicReason: "Approved by RewindGuard execution policy.",
        enforcementMode: "SHADOW",
        shadowWouldBlockDecision: shadowedDecision,
        httpStatus: 200,
        upstreamStatus: 200,
        upstreamRefundId: upstreamResult.refund.id,
        extraPublicBody: {
          refund: upstreamResult.refund,
          transaction: upstreamResult.transaction,
          idempotentReplay: upstreamResult.idempotentReplay,
        },
        responseHeaders: shadowHeaders,
      });
    }

    return createAuditAndRespond({
      agentId: agent.agentId,
      payloadJson,
      amountCents,
      clientIdempotencyKey,
      effectiveKey,
      decision: "ALLOWED",
      internalReason: evaluation.internalReason,
      publicReason: evaluation.publicReason,
      enforcementMode,
      shadowWouldBlockDecision: null,
      httpStatus: 200,
      upstreamStatus: 200,
      upstreamRefundId: upstreamResult.refund.id,
      extraPublicBody: {
        refund: upstreamResult.refund,
        transaction: upstreamResult.transaction,
        idempotentReplay: upstreamResult.idempotentReplay,
      },
      responseHeaders: shadowHeaders,
    });
  });
}
