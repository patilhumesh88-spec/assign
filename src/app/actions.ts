"use server";

import { verifyAdminSession } from "@/lib/auth/admin";
import {
  ControlPlaneError,
  recordRollbackAudit,
  toggleKillSwitchWithAudit,
  updatePolicyWithAudit,
} from "@/lib/policy/admin-service";
import {
  KillSwitchRequestSchema,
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
        restoredIds: result.restoredTransactions.map((t) => t.id),
      },
    });
    return {
      ok: true as const,
      actionLog: result.updatedLog,
      restoredTransactions: result.restoredTransactions,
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
