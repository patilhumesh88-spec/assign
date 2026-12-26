import { prisma } from "@/lib/db";
import { replayPolicyAgainstLogs } from "./replay";
import type {
  KillSwitchRequest,
  PolicyReplayRequest,
  PolicyUpdateInput,
} from "./schemas";

export class ControlPlaneError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "ControlPlaneError";
  }
}

export async function updatePolicyWithAudit(params: {
  input: PolicyUpdateInput;
  actor: string;
}) {
  return prisma.$transaction(async (tx) => {
    const existing =
      (await tx.policyRule.findFirst({
        where: { active: true },
        orderBy: { id: "asc" },
      })) ?? (await tx.policyRule.findFirst({ orderBy: { id: "asc" } }));

    const nextHardBlockRefundCents = Math.max(
      params.input.maxRefundCents,
      params.input.hardBlockRefundCents ??
        existing?.hardBlockRefundCents ??
        30000
    );

    const nextData = {
      maxRefundCents: params.input.maxRefundCents,
      hardBlockRefundCents: nextHardBlockRefundCents,
      maxActionsPerMinute: params.input.maxActionsPerMinute,
      maxRollingSpendCents:
        params.input.maxRollingSpendCents ??
        existing?.maxRollingSpendCents ??
        30000,
      rollingWindowMinutes:
        params.input.rollingWindowMinutes ??
        existing?.rollingWindowMinutes ??
        60,
      enforcementMode:
        params.input.enforcementMode ?? existing?.enforcementMode ?? "ENFORCE",
      active: true,
    };

    const rule = existing
      ? await tx.policyRule.update({
          where: { id: existing.id },
          data: nextData,
        })
      : await tx.policyRule.create({
          data: {
            name: "default-refund-guard",
            ...nextData,
          },
        });

    const auditEvent = await tx.controlPlaneAudit.create({
      data: {
        actor: params.actor,
        eventType: "POLICY_UPDATED",
        detailsJson: JSON.stringify({
          ruleId: rule.id,
          before: existing
            ? {
                maxRefundCents: existing.maxRefundCents,
                hardBlockRefundCents: existing.hardBlockRefundCents,
                maxActionsPerMinute: existing.maxActionsPerMinute,
                maxRollingSpendCents: existing.maxRollingSpendCents,
                rollingWindowMinutes: existing.rollingWindowMinutes,
                enforcementMode: existing.enforcementMode,
              }
            : null,
          after: {
            maxRefundCents: rule.maxRefundCents,
            hardBlockRefundCents: rule.hardBlockRefundCents,
            maxActionsPerMinute: rule.maxActionsPerMinute,
            maxRollingSpendCents: rule.maxRollingSpendCents,
            rollingWindowMinutes: rule.rollingWindowMinutes,
            enforcementMode: rule.enforcementMode,
          },
        }),
      },
    });

    return { rule, auditEvent };
  });
}

export async function toggleKillSwitchWithAudit(params: {
  input: KillSwitchRequest;
  actor: string;
}) {
  return prisma.$transaction(async (tx) => {
    if (params.input.scope === "GLOBAL") {
      const existing = await tx.policyRule.findFirst({
        where: { active: true },
        orderBy: { id: "asc" },
      });
      if (!existing) {
        throw new ControlPlaneError(
          404,
          "No active PolicyRule found for global kill switch."
        );
      }

      const rule = await tx.policyRule.update({
        where: { id: existing.id },
        data: { globalKillSwitch: params.input.enabled },
      });

      const auditEvent = await tx.controlPlaneAudit.create({
        data: {
          actor: params.actor,
          eventType: "KILL_SWITCH_TOGGLED",
          detailsJson: JSON.stringify({
            scope: "GLOBAL",
            before: existing.globalKillSwitch,
            after: rule.globalKillSwitch,
          }),
        },
      });

      return { scope: "GLOBAL" as const, rule, auditEvent };
    }

    const agent = await tx.agentKey.findUnique({
      where: { agentId: params.input.agentId },
    });
    if (!agent) {
      throw new ControlPlaneError(
        404,
        `AgentKey "${params.input.agentId}" not found.`
      );
    }

    const updatedAgent = await tx.agentKey.update({
      where: { id: agent.id },
      data: { killed: params.input.enabled },
    });

    const auditEvent = await tx.controlPlaneAudit.create({
      data: {
        actor: params.actor,
        eventType: "AGENT_KILLED",
        detailsJson: JSON.stringify({
          scope: "AGENT",
          agentId: updatedAgent.agentId,
          before: agent.killed,
          after: updatedAgent.killed,
        }),
      },
    });

    return {
      scope: "AGENT" as const,
      agent: {
        agentId: updatedAgent.agentId,
        name: updatedAgent.name,
        killed: updatedAgent.killed,
      },
      auditEvent,
    };
  });
}

export async function recordRollbackAudit(params: {
  actor: string;
  details: Record<string, unknown>;
}) {
  return prisma.controlPlaneAudit.create({
    data: {
      actor: params.actor,
      eventType: "ROLLBACK_EXECUTED",
      detailsJson: JSON.stringify(params.details),
    },
  });
}

const MAX_REPLAY_SCAN_LOGS = 5000;

export async function runHistoricalPolicyReplay(input: PolicyReplayRequest) {
  const lookbackStart = new Date(
    Date.now() - input.lookbackHours * 60 * 60 * 1000
  );
  const rawLogs = await prisma.actionLog.findMany({
    where: {
      createdAt: { gte: lookbackStart },
      ...(input.agentId ? { agentId: input.agentId } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_REPLAY_SCAN_LOGS + 1,
    select: {
      id: true,
      agentId: true,
      amountCents: true,
      decision: true,
      createdAt: true,
    },
  });

  const truncated = rawLogs.length > MAX_REPLAY_SCAN_LOGS;
  const boundedLogs = truncated
    ? rawLogs.slice(0, MAX_REPLAY_SCAN_LOGS)
    : rawLogs;

  const report = replayPolicyAgainstLogs({
    candidateRule: {
      maxRefundCents: input.maxRefundCents,
      hardBlockRefundCents:
        input.hardBlockRefundCents ?? input.maxRefundCents,
      maxActionsPerMinute: input.maxActionsPerMinute,
      maxRollingSpendCents: input.maxRollingSpendCents,
      rollingWindowMinutes: input.rollingWindowMinutes,
    },
    logs: boundedLogs,
  });

  return {
    lookbackHours: input.lookbackHours,
    agentId: input.agentId ?? null,
    truncated,
    ...report,
  };
}
