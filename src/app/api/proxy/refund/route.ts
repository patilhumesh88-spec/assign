import { randomUUID } from "node:crypto";
import type { ActionLog, StateSnapshot } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyAgentKey } from "@/lib/auth/agent";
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
const DEV_FALLBACK_UPSTREAM_SECRET = "rg_upstream_dev_secret";
const DEV_FALLBACK_UPSTREAM_BASE_URL = "http://127.0.0.1:3000";

const TERMINAL_CACHE_DECISIONS = new Set([
  "ALLOWED",
  "TARGET_REJECTED",
  "BLOCKED_POLICY",
]);

const UpstreamTransactionMetaSchema = z.object({
  transaction: z.object({
    id: z.string().min(1),
    customerEmail: z.string().email(),
    currency: z.string().min(1),
    amountCents: z.number().int(),
    refundedCents: z.number().int(),
    status: z.string(),
  }),
});

const UpstreamSuccessSchema = z.object({
  refund: z
    .object({
      id: z.string().min(1),
      transactionId: z.string().min(1),
      amountCents: z.number().int(),
      idempotencyKey: z.string().min(1),
    })
    .passthrough(),
  transaction: z.record(z.string(), z.unknown()),
  idempotentReplay: z.boolean().optional(),
});

function getServerUpstreamSecret(): string | null {
  const configured = process.env.UPSTREAM_STRIPE_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV !== "production") return DEV_FALLBACK_UPSTREAM_SECRET;
  return null;
}

function resolveUpstreamBaseUrl(): string | null {
  const configured = process.env.UPSTREAM_STRIPE_BASE_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (process.env.NODE_ENV !== "production") {
    return DEV_FALLBACK_UPSTREAM_BASE_URL;
  }
  return null;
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

  let storedPayload: Record<string, unknown> = {
    allowed: existingLog.decision === "ALLOWED",
    decision: existingLog.decision,
    reason:
      existingLog.decision === "ALLOWED"
        ? "Approved by RewindGuard execution policy."
        : "Action blocked by execution policy.",
  };

  if (existingLog.responseJson) {
    try {
      const parsed: unknown = JSON.parse(existingLog.responseJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        storedPayload = parsed as Record<string, unknown>;
      }
    } catch {
      // Fallback to redacted payload if responseJson cannot be parsed
    }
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
      headers: { "X-Idempotent-Replay": "true" },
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
  httpStatus: number;
  upstreamStatus: number | null;
  upstreamRefundId?: string | null;
  extraPublicBody?: Record<string, unknown>;
}) {
  const isTerminalCacheable = TERMINAL_CACHE_DECISIONS.has(params.decision);
  const responseBody: Record<string, unknown> = {
    allowed: params.decision === "ALLOWED",
    decision: params.decision,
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
    { status: params.httpStatus }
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
              in: ["ALLOWED", "UPSTREAM_ERROR", "UPSTREAM_TIMEOUT"],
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
        decision: "ALLOWED",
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

    if (!evaluation.allowed) {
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
        httpStatus,
        upstreamStatus: null,
      });
    }

    // Verify ownership & currency against upstream target metadata over HTTP
    let metaRes: Response;
    try {
      metaRes = await fetch(
        `${upstreamBaseUrl}/api/mock-stripe/transactions/${encodeURIComponent(transactionId)}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${upstreamSecret}`,
          },
          signal: AbortSignal.timeout(5000),
        }
      );
    } catch (error) {
      const isTimeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      const decision = isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR";
      const status = isTimeout ? 504 : 502;
      const reason = isTimeout
        ? "Upstream transaction lookup timed out after 5000ms."
        : error instanceof Error
          ? `Upstream transaction lookup failed: ${error.message}`
          : "Upstream transaction lookup failed.";

      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision,
        internalReason: reason,
        publicReason: "Upstream payment provider temporarily unavailable.",
        httpStatus: status,
        upstreamStatus: null,
      });
    }

    if (metaRes.status === 404) {
      const reason = `MockTransaction "${transactionId}" not found.`;
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: "TARGET_REJECTED",
        internalReason: reason,
        publicReason: "Target transaction could not be found.",
        httpStatus: 404,
        upstreamStatus: 404,
      });
    }

    if (!metaRes.ok) {
      const reason = `Upstream transaction lookup failed with HTTP ${metaRes.status}.`;
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: "UPSTREAM_ERROR",
        internalReason: reason,
        publicReason: "Upstream payment provider returned an error.",
        httpStatus: 502,
        upstreamStatus: metaRes.status,
      });
    }

    let metaJson: unknown = null;
    try {
      metaJson = await metaRes.json();
    } catch {
      metaJson = null;
    }

    const parsedMeta = UpstreamTransactionMetaSchema.safeParse(metaJson);
    if (!parsedMeta.success) {
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: "UPSTREAM_ERROR",
        internalReason:
          "Upstream transaction lookup returned an invalid response payload.",
        publicReason: "Upstream payment provider returned an invalid payload.",
        httpStatus: 502,
        upstreamStatus: 502,
      });
    }

    const targetMeta = parsedMeta.data.transaction;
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
        httpStatus: 403,
        upstreamStatus: null,
      });
    }

    const upstreamHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${upstreamSecret}`,
      "Idempotency-Key": effectiveKey,
    };
    if (simulatedError) {
      upstreamHeaders["X-Mock-Simulate-Error"] = simulatedError;
    }

    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(`${upstreamBaseUrl}/api/mock-stripe/refund`, {
        method: "POST",
        headers: upstreamHeaders,
        body: JSON.stringify({ transactionId, amountCents }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      const isTimeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      const decision = isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR";
      const status = isTimeout ? 504 : 502;
      const reason = isTimeout
        ? "Upstream payment provider timed out after 5000ms."
        : error instanceof Error
          ? `Upstream HTTP call failed: ${error.message}`
          : "Upstream HTTP call failed.";

      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision,
        internalReason: reason,
        publicReason: isTimeout
          ? "Upstream payment provider timed out."
          : "Upstream payment provider error.",
        httpStatus: status,
        upstreamStatus: null,
      });
    }

    let upstreamData: unknown = null;
    try {
      upstreamData = await upstreamRes.json();
    } catch {
      upstreamData = null;
    }

    const upstreamErrorMsg =
      upstreamData &&
      typeof upstreamData === "object" &&
      "error" in upstreamData &&
      typeof (upstreamData as { error: unknown }).error === "string"
        ? (upstreamData as { error: string }).error
        : null;

    if (upstreamRes.status === 200) {
      const parsedSuccess = UpstreamSuccessSchema.safeParse(upstreamData);
      if (!parsedSuccess.success) {
        return createAuditAndRespond({
          agentId: agent.agentId,
          payloadJson,
          amountCents,
          clientIdempotencyKey,
          effectiveKey,
          decision: "UPSTREAM_ERROR",
          internalReason:
            "Upstream payment provider returned an invalid refund payload.",
          publicReason: "Upstream payment provider returned an invalid payload.",
          httpStatus: 502,
          upstreamStatus: 502,
        });
      }

      const { refund, transaction, idempotentReplay } = parsedSuccess.data;
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: "ALLOWED",
        internalReason: evaluation.internalReason,
        publicReason: evaluation.publicReason,
        httpStatus: 200,
        upstreamStatus: 200,
        upstreamRefundId: refund.id,
        extraPublicBody: {
          refund,
          transaction,
          idempotentReplay: Boolean(idempotentReplay),
        },
      });
    }

    if (
      upstreamRes.status === 400 ||
      upstreamRes.status === 404 ||
      upstreamRes.status === 409
    ) {
      const reason =
        upstreamErrorMsg ??
        `Upstream target rejected request with HTTP ${upstreamRes.status}.`;
      return createAuditAndRespond({
        agentId: agent.agentId,
        payloadJson,
        amountCents,
        clientIdempotencyKey,
        effectiveKey,
        decision: "TARGET_REJECTED",
        internalReason: reason,
        publicReason: reason,
        httpStatus: upstreamRes.status,
        upstreamStatus: upstreamRes.status,
        extraPublicBody: { error: reason },
      });
    }

    const reason =
      upstreamErrorMsg ??
      `Upstream payment provider error (HTTP ${upstreamRes.status}).`;
    return createAuditAndRespond({
      agentId: agent.agentId,
      payloadJson,
      amountCents,
      clientIdempotencyKey,
      effectiveKey,
      decision: "UPSTREAM_ERROR",
      internalReason: reason,
      publicReason: "Upstream payment provider error.",
      httpStatus: 502,
      upstreamStatus: upstreamRes.status,
    });
  });
}
