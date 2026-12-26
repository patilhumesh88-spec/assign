import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { verifyAgentKey } from "@/lib/auth/agent";
import { featureFlagAdapter } from "@/lib/connectors/feature-flags";
import { ConnectorUpstreamError } from "@/lib/connectors/types";
import { prisma } from "@/lib/db";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import {
  evaluateAgentGatePolicy,
  RATE_LIMIT_WINDOW_MS,
} from "@/lib/policy/evaluator";
import { FeatureFlagUpdateRequestSchema } from "@/lib/snapshot/schemas";
import { serializeAgentEvaluation } from "@/lib/snapshot/service";

export const dynamic = "force-dynamic";

function mapConnectorErrorToDecision(err: ConnectorUpstreamError): {
  decision: "TARGET_REJECTED" | "UPSTREAM_TIMEOUT" | "UPSTREAM_ERROR";
  httpStatus: number;
} {
  if (err.isTimeout) {
    return { decision: "UPSTREAM_TIMEOUT", httpStatus: 504 };
  }
  if (
    err.statusCode === 400 ||
    err.statusCode === 404 ||
    err.statusCode === 409
  ) {
    return { decision: "TARGET_REJECTED", httpStatus: err.statusCode };
  }
  return { decision: "UPSTREAM_ERROR", httpStatus: 502 };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ key: string }> }
) {
  const authResult = await verifyAgentKey(request);
  if (!authResult.ok) return authResult.response;
  const { agent } = authResult;

  const { key: rawKey } = await context.params;
  const key = rawKey?.trim();
  if (!key) {
    return NextResponse.json(
      { error: "Feature flag key parameter is required." },
      { status: 400 }
    );
  }

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = FeatureFlagUpdateRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  const { enabled, rolloutPercent } = parsed.data;
  const endpointLabel = `/api/proxy/flags/${key}`;
  const payloadJson = JSON.stringify({
    agentId: agent.agentId,
    key,
    enabled,
    rolloutPercent,
  });

  const clientIdempotencyKey =
    request.headers.get("idempotency-key")?.trim() || null;
  const effectiveKey = clientIdempotencyKey ?? randomUUID();

  return serializeAgentEvaluation(agent.agentId, async () => {
    if (clientIdempotencyKey) {
      const existingLog = await prisma.actionLog.findUnique({
        where: {
          agentId_idempotencyKey: {
            agentId: agent.agentId,
            idempotencyKey: clientIdempotencyKey,
          },
        },
      });
      if (existingLog) {
        if (existingLog.payloadJson !== payloadJson) {
          return NextResponse.json(
            {
              error: `Idempotency-Key "${clientIdempotencyKey}" was already used with a different payload.`,
            },
            { status: 409 }
          );
        }
        let storedPayload: Record<string, unknown> = {
          allowed: existingLog.decision === "ALLOWED",
          decision: existingLog.decision,
          reversibility: existingLog.reversibility,
          reason: existingLog.reason,
        };
        if (existingLog.responseJson) {
          try {
            const parsedStored: unknown = JSON.parse(existingLog.responseJson);
            if (
              parsedStored &&
              typeof parsedStored === "object" &&
              !Array.isArray(parsedStored)
            ) {
              storedPayload = parsedStored as Record<string, unknown>;
            }
          } catch {
            // Keep fallback payload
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

    const gate = evaluateAgentGatePolicy({
      agentId: agent.agentId,
      agentKilled: currentAgent.killed,
      rule: activeRule,
      recentActionTimestamps: recentRateLogs.map((row) => row.createdAt),
      totalRequestsInWindow,
      now,
    });

    if (!gate.allowed) {
      const decision = gate.decision ?? "BLOCKED_POLICY";
      const httpStatus = decision === "BLOCKED_LOOP" ? 429 : 403;
      const responseBody = {
        allowed: false,
        decision,
        reversibility: "REVERSIBLE",
        reason: gate.publicReason,
      };
      const log = await prisma.actionLog.create({
        data: {
          agentId: agent.agentId,
          endpoint: endpointLabel,
          payloadJson,
          amountCents: null,
          decision,
          reason: gate.internalReason,
          enforcementMode: "ENFORCE",
          reversibility: "REVERSIBLE",
          idempotencyKey: decision === "BLOCKED_POLICY" ? effectiveKey : null,
          clientIdempotencyKey,
          httpStatus,
          upstreamStatus: null,
          responseJson: JSON.stringify(responseBody),
          rolledBack: false,
        },
      });
      return NextResponse.json(
        { ...responseBody, actionLogId: log.id, agentId: log.agentId },
        { status: httpStatus }
      );
    }

    let beforeState;
    try {
      beforeState = await featureFlagAdapter.fetchBefore({
        key,
        enabled,
        rolloutPercent,
      });
    } catch (error) {
      const err =
        error instanceof ConnectorUpstreamError
          ? error
          : new ConnectorUpstreamError(502, null, false, "Upstream failed.");
      const mapped = mapConnectorErrorToDecision(err);
      const responseBody = {
        allowed: false,
        decision: mapped.decision,
        reversibility: "REVERSIBLE",
        reason: err.message,
      };
      const log = await prisma.actionLog.create({
        data: {
          agentId: agent.agentId,
          endpoint: endpointLabel,
          payloadJson,
          amountCents: null,
          decision: mapped.decision,
          reason: err.message,
          enforcementMode: "ENFORCE",
          reversibility: "REVERSIBLE",
          idempotencyKey:
            mapped.decision === "TARGET_REJECTED" ? effectiveKey : null,
          clientIdempotencyKey,
          httpStatus: mapped.httpStatus,
          upstreamStatus: err.upstreamStatus,
          responseJson: JSON.stringify(responseBody),
          rolledBack: false,
        },
      });
      return NextResponse.json(
        { ...responseBody, actionLogId: log.id, agentId: log.agentId },
        { status: mapped.httpStatus }
      );
    }

    const beforeStateJson = JSON.stringify(beforeState);
    const { actionLog, snapshot } = await prisma.$transaction(async (tx) => {
      const createdLog = await tx.actionLog.create({
        data: {
          agentId: agent.agentId,
          endpoint: endpointLabel,
          payloadJson,
          amountCents: null,
          decision: "ALLOWED",
          reason: `Reversible feature flag mutation on "${key}": enabled=${enabled}, rolloutPercent=${rolloutPercent}% (within rate limit ${gate.recentActionsInWindow + 1}/${activeRule?.maxActionsPerMinute ?? 5} in 60s).`,
          enforcementMode: "ENFORCE",
          reversibility: "REVERSIBLE",
          idempotencyKey: null,
          clientIdempotencyKey,
          httpStatus: 200,
          upstreamStatus: null,
          rolledBack: false,
        },
      });

      const createdSnap = await tx.stateSnapshot.create({
        data: {
          actionLogId: createdLog.id,
          targetTable: "MockFeatureFlag",
          targetRecordId: key,
          beforeStateJson,
          afterStateJson: null,
        },
      });

      return { actionLog: createdLog, snapshot: createdSnap };
    });

    try {
      const executedState = await featureFlagAdapter.execute({
        key,
        enabled,
        rolloutPercent,
      });
      const afterState = await featureFlagAdapter.fetchAfter(
        { key, enabled, rolloutPercent },
        executedState
      );

      const responseBody = {
        allowed: true,
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: `Feature flag "${key}" updated.`,
        flag: afterState,
      };

      await prisma.$transaction([
        prisma.stateSnapshot.update({
          where: { id: snapshot.id },
          data: { afterStateJson: JSON.stringify(afterState) },
        }),
        prisma.actionLog.update({
          where: { id: actionLog.id },
          data: {
            upstreamStatus: 200,
            idempotencyKey: clientIdempotencyKey,
            responseJson: JSON.stringify(responseBody),
          },
        }),
      ]);

      return NextResponse.json(
        {
          ...responseBody,
          actionLogId: actionLog.id,
          agentId: actionLog.agentId,
        },
        { status: 200 }
      );
    } catch (error) {
      const err =
        error instanceof ConnectorUpstreamError
          ? error
          : new ConnectorUpstreamError(502, null, false, "Upstream failed.");
      const mapped = mapConnectorErrorToDecision(err);
      const responseBody = {
        allowed: false,
        decision: mapped.decision,
        reversibility: "REVERSIBLE",
        reason: err.message,
      };

      // Leave afterStateJson null so failed mutations cannot be rolled back
      await prisma.actionLog.update({
        where: { id: actionLog.id },
        data: {
          decision: mapped.decision,
          reason: err.message,
          httpStatus: mapped.httpStatus,
          upstreamStatus: err.upstreamStatus,
          idempotencyKey:
            mapped.decision === "TARGET_REJECTED" ? effectiveKey : null,
          responseJson: JSON.stringify(responseBody),
        },
      });

      return NextResponse.json(
        {
          ...responseBody,
          actionLogId: actionLog.id,
          agentId: actionLog.agentId,
        },
        { status: mapped.httpStatus }
      );
    }
  });
}
