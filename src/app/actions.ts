"use server";

import { z } from "zod";
import { verifyAdminSession } from "@/lib/auth/admin";
import {
  ControlPlaneError,
  recordRollbackAudit,
  runHistoricalPolicyReplay,
  toggleKillSwitchWithAudit,
  updatePolicyWithAudit,
} from "@/lib/policy/admin-service";
import { decideApprovalRequest } from "@/lib/policy/approval-service";
import {
  ApprovalDecisionRequestSchema,
  KillSwitchRequestSchema,
  PolicyReplayRequestSchema,
  PolicyUpdateSchema,
} from "@/lib/policy/schemas";
import {
  RollbackError,
  rollbackActionById,
  rollbackAllForAgent,
} from "@/lib/snapshot/service";

export async function updatePolicyAction(rawInput: unknown) {
  if (!(await verifyAdminSession())) {
    return { ok: false as const, error: "Unauthorized" };
  }

  const parsed = PolicyUpdateSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }

  try {
    const { rule, auditEvent } = await updatePolicyWithAudit({
      input: parsed.data,
      actor: "dashboard-admin",
    });
    return {
      ok: true as const,
      rule: { ...rule, updatedAt: rule.updatedAt.toISOString() },
      auditEvent: { ...auditEvent, createdAt: auditEvent.createdAt.toISOString() },
    };
  } catch (error) {
    return {
      ok: false as const,
      error:
        error instanceof Error ? error.message : "Failed to update policy.",
    };
  }
}

export async function toggleKillSwitchAction(rawInput: unknown) {
  if (!(await verifyAdminSession())) {
    return { ok: false as const, error: "Unauthorized" };
  }

  const parsed = KillSwitchRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }

  try {
    const result = await toggleKillSwitchWithAudit({
      input: parsed.data,
      actor: "dashboard-admin",
    });
    return { ok: true as const, result };
  } catch (error) {
    if (error instanceof ControlPlaneError) {
      return { ok: false as const, error: error.message };
    }
    return {
      ok: false as const,
      error:
        error instanceof Error ? error.message : "Failed to toggle kill switch.",
    };
  }
}

export async function rollbackActionLogAction(actionLogId: string) {
  if (!(await verifyAdminSession())) {
    return { ok: false as const, error: "Unauthorized" };
  }

  try {
    const result = await rollbackActionById(actionLogId);
    await recordRollbackAudit({
      actor: "dashboard-admin",
      details: {
        mode: "SINGLE",
        actionLogId: result.updatedLog.id,
        agentId: result.updatedLog.agentId,
        restoredIds: [
          ...result.restoredTransactions.map((t) => t.id),
          ...result.restoredFlags.map((f) => f.key),
        ],
      },
    });
    return {
      ok: true as const,
      actionLog: result.updatedLog,
      restoredTransactions: result.restoredTransactions,
      restoredFlags: result.restoredFlags,
    };
  } catch (error) {
    if (error instanceof RollbackError) {
      return { ok: false as const, error: error.message };
    }
    return { ok: false as const, error: "Failed to roll back action." };
  }
}

export async function rollbackAgentActionsAction(agentId: string) {
  if (!(await verifyAdminSession())) {
    return { ok: false as const, error: "Unauthorized" };
  }

  try {
    const result = await rollbackAllForAgent(agentId);
    await recordRollbackAudit({
      actor: "dashboard-admin",
      details: {
        mode: "BATCH",
        agentId: result.agentId,
        rolledBackCount: result.rolledBackCount,
        actionLogIds: result.actionLogIds,
        failedCount: result.failed.length,
      },
    });
    return { ok: true as const, ...result };
  } catch (error) {
    if (error instanceof RollbackError) {
      return { ok: false as const, error: error.message };
    }
    return { ok: false as const, error: "Failed to batch roll back agent." };
  }
}

export async function replayPolicyAction(rawInput: unknown) {
  if (!(await verifyAdminSession())) {
    return { ok: false as const, error: "Unauthorized" };
  }

  const parsed = PolicyReplayRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }

  try {
    const report = await runHistoricalPolicyReplay(parsed.data);
    return { ok: true as const, report };
  } catch (error) {
    return {
      ok: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to run historical policy replay.",
    };
  }
}

const DecideApprovalActionSchema = ApprovalDecisionRequestSchema.extend({
  approvalId: z.string().trim().min(1, "approvalId is required"),
});

export async function decideApprovalAction(rawInput: unknown) {
  if (!(await verifyAdminSession())) {
    return { ok: false as const, error: "Unauthorized" };
  }

  const parsed = DecideApprovalActionSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }

  try {
    const result = await decideApprovalRequest({
      approvalId: parsed.data.approvalId,
      input: {
        action: parsed.data.action,
        reviewNote: parsed.data.reviewNote,
      },
      actor: "dashboard-admin",
    });

    if (!result.ok) {
      return { ok: false as const, error: result.error };
    }

    return {
      ok: true as const,
      approval: {
        ...result.approval,
        expiresAt: result.approval.expiresAt.toISOString(),
        createdAt: result.approval.createdAt.toISOString(),
        decidedAt: result.approval.decidedAt?.toISOString() ?? null,
      },
    };
  } catch (error) {
    if (error instanceof ControlPlaneError) {
      return { ok: false as const, error: error.message };
    }
    return {
      ok: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to resolve approval request.",
    };
  }
}
