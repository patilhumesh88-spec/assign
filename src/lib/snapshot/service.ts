import type { ActionLog, MockTransaction, Prisma, StateSnapshot } from "@prisma/client";
import { featureFlagAdapter } from "@/lib/connectors/feature-flags";
import { ConnectorUpstreamError } from "@/lib/connectors/types";
import { prisma } from "@/lib/db";
import {
  FeatureFlagSnapshotSchema,
  TransactionSnapshotSchema,
  type FeatureFlagSnapshot,
  type TransactionSnapshot,
} from "./schemas";

type ActionLogWithSnapshots = ActionLog & { snapshots: StateSnapshot[] };

const globalForLock = globalThis as typeof globalThis & {
  __rewindGuardAgentLocks?: Map<string, Promise<void>>;
};

const agentLocks =
  globalForLock.__rewindGuardAgentLocks ??
  (globalForLock.__rewindGuardAgentLocks = new Map());

/**
 * Serializes proxy evaluation and rollback mutations per agentId so concurrent
 * calls observe deterministic rate-limit and snapshot state in SQLite.
 */
export async function serializeAgentEvaluation<T>(
  agentId: string,
  task: () => Promise<T>
): Promise<T> {
  const prev = agentLocks.get(agentId) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  agentLocks.set(agentId, chained);

  await prev;
  try {
    return await task();
  } finally {
    release();
    if (agentLocks.get(agentId) === chained) {
      agentLocks.delete(agentId);
    }
  }
}

export class RollbackError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "RollbackError";
  }
}

function parseTransactionSnapshot(
  jsonText: string,
  snapshotId: string,
  fieldLabel: string
): TransactionSnapshot {
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(jsonText);
  } catch {
    throw new RollbackError(
      500,
      `Invalid JSON in StateSnapshot "${snapshotId}" (${fieldLabel}).`
    );
  }

  const parsed = TransactionSnapshotSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new RollbackError(
      500,
      `Corrupted StateSnapshot "${snapshotId}" (${fieldLabel}) schema.`
    );
  }

  return parsed.data;
}

function parseFeatureFlagSnapshot(
  jsonText: string,
  snapshotId: string,
  fieldLabel: string
): FeatureFlagSnapshot {
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(jsonText);
  } catch {
    throw new RollbackError(
      500,
      `Invalid JSON in StateSnapshot "${snapshotId}" (${fieldLabel}).`
    );
  }

  const parsed = FeatureFlagSnapshotSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new RollbackError(
      500,
      `Corrupted StateSnapshot "${snapshotId}" (${fieldLabel}) schema.`
    );
  }

  return parsed.data;
}

function validateRollbackEligible(actionLog: ActionLogWithSnapshots) {
  if (actionLog.reversibility !== "REVERSIBLE") {
    throw new RollbackError(
      400,
      "Action is NON_REVERSIBLE; payment refunds cannot be rolled back."
    );
  }

  if (actionLog.decision !== "ALLOWED") {
    throw new RollbackError(
      400,
      `Cannot roll back action with decision "${actionLog.decision}".`
    );
  }

  if (actionLog.rolledBack) {
    throw new RollbackError(
      409,
      `ActionLog "${actionLog.id}" has already been rolled back.`
    );
  }

  if (actionLog.snapshots.length === 0) {
    throw new RollbackError(
      409,
      `ActionLog "${actionLog.id}" has no StateSnapshot to restore.`
    );
  }
}

/**
 * Persists an ALLOWED ActionLog and its pre-mutation StateSnapshot before
 * mutating the target MockTransaction record.
 */
export async function persistPreMutationSnapshot(params: {
  agentId: string;
  endpoint: string;
  payloadJson: string;
  reason: string;
  beforeTransaction: MockTransaction;
}) {
  const beforeStateJson = JSON.stringify({
    id: params.beforeTransaction.id,
    customerEmail: params.beforeTransaction.customerEmail,
    amountCents: params.beforeTransaction.amountCents,
    status: params.beforeTransaction.status,
    updatedAt: params.beforeTransaction.updatedAt.toISOString(),
  });

  return prisma.$transaction(async (tx) => {
    const actionLog = await tx.actionLog.create({
      data: {
        agentId: params.agentId,
        endpoint: params.endpoint,
        payloadJson: params.payloadJson,
        decision: "ALLOWED",
        reason: params.reason,
        reversibility: "REVERSIBLE",
        rolledBack: false,
      },
    });

    const snapshot = await tx.stateSnapshot.create({
      data: {
        actionLogId: actionLog.id,
        targetTable: "MockTransaction",
        targetRecordId: params.beforeTransaction.id,
        beforeStateJson,
        afterStateJson: null,
      },
    });

    return { actionLog, snapshot };
  });
}

export async function finalizeAfterSnapshot(
  snapshotId: string,
  afterTransaction: MockTransaction
) {
  const afterStateJson = JSON.stringify({
    id: afterTransaction.id,
    customerEmail: afterTransaction.customerEmail,
    amountCents: afterTransaction.amountCents,
    status: afterTransaction.status,
    updatedAt: afterTransaction.updatedAt.toISOString(),
  });

  return prisma.stateSnapshot.update({
    where: { id: snapshotId },
    data: { afterStateJson },
  });
}

async function restoreActionLogInTx(
  tx: Prisma.TransactionClient,
  actionLog: ActionLogWithSnapshots
) {
  if (actionLog.reversibility !== "REVERSIBLE") {
    throw new RollbackError(
      400,
      "Action is NON_REVERSIBLE; payment refunds cannot be rolled back."
    );
  }

  if (actionLog.snapshots.length === 0) {
    throw new RollbackError(
      409,
      `ActionLog "${actionLog.id}" has no StateSnapshot to restore.`
    );
  }

  const claimed = await tx.actionLog.updateMany({
    where: {
      id: actionLog.id,
      decision: "ALLOWED",
      reversibility: "REVERSIBLE",
      rolledBack: false,
    },
    data: { rolledBack: true },
  });

  if (claimed.count === 0) {
    throw new RollbackError(
      409,
      `ActionLog "${actionLog.id}" has already been rolled back.`
    );
  }

  const restoredTransactions: MockTransaction[] = [];

  for (const snapshot of [...actionLog.snapshots].reverse()) {
    if (snapshot.targetTable !== "MockTransaction") {
      throw new RollbackError(
        400,
        `Unsupported snapshot target table: ${snapshot.targetTable}`
      );
    }

    if (!snapshot.afterStateJson) {
      throw new RollbackError(
        409,
        `StateSnapshot "${snapshot.id}" has no afterStateJson (mutation did not complete).`
      );
    }

    const beforeState = parseTransactionSnapshot(
      snapshot.beforeStateJson,
      snapshot.id,
      "beforeStateJson"
    );
    const afterState = parseTransactionSnapshot(
      snapshot.afterStateJson,
      snapshot.id,
      "afterStateJson"
    );

    const current = await tx.mockTransaction.findUnique({
      where: { id: snapshot.targetRecordId },
    });

    if (!current) {
      throw new RollbackError(
        404,
        `Target MockTransaction "${snapshot.targetRecordId}" not found.`
      );
    }

    if (
      current.status !== afterState.status ||
      current.amountCents !== afterState.amountCents
    ) {
      throw new RollbackError(
        409,
        "State has drifted since this action; roll back newer actions first."
      );
    }

    const restored = await tx.mockTransaction.update({
      where: { id: snapshot.targetRecordId },
      data: {
        customerEmail: beforeState.customerEmail,
        amountCents: beforeState.amountCents,
        status: beforeState.status,
        ...(beforeState.currency ? { currency: beforeState.currency } : {}),
        ...(typeof beforeState.refundedCents === "number"
          ? { refundedCents: beforeState.refundedCents }
          : {}),
      },
    });
    restoredTransactions.push(restored);
  }

  return {
    updatedLog: { ...actionLog, rolledBack: true },
    restoredTransactions,
    restoredFlags: [] as FeatureFlagSnapshot[],
  };
}

/**
 * Executes HTTP-based drift detection and compensation outside any Prisma
 * transaction so database connections are never held open across fetch().
 */
async function restoreRemoteConnectorActionLog(
  actionLog: ActionLogWithSnapshots
) {
  validateRollbackEligible(actionLog);

  const orderedSnapshots = [...actionLog.snapshots].reverse();
  const parsedPairs: Array<{
    snapshot: StateSnapshot;
    beforeState: FeatureFlagSnapshot;
    afterState: FeatureFlagSnapshot;
  }> = [];

  for (const snapshot of orderedSnapshots) {
    if (snapshot.targetTable !== "MockFeatureFlag") {
      throw new RollbackError(
        400,
        `Unsupported remote snapshot target table: ${snapshot.targetTable}`
      );
    }

    if (!snapshot.afterStateJson) {
      throw new RollbackError(
        409,
        `StateSnapshot "${snapshot.id}" has no afterStateJson (mutation did not complete).`
      );
    }

    const beforeState = parseFeatureFlagSnapshot(
      snapshot.beforeStateJson,
      snapshot.id,
      "beforeStateJson"
    );
    const afterState = parseFeatureFlagSnapshot(
      snapshot.afterStateJson,
      snapshot.id,
      "afterStateJson"
    );

    let liveState: FeatureFlagSnapshot;
    try {
      liveState = await featureFlagAdapter.fetchBefore({
        key: snapshot.targetRecordId,
        enabled: beforeState.enabled,
        rolloutPercent: beforeState.rolloutPercent,
      });
    } catch (error) {
      if (error instanceof ConnectorUpstreamError) {
        throw new RollbackError(
          error.statusCode === 404 ? 404 : error.statusCode,
          error.statusCode === 404
            ? `Target MockFeatureFlag "${snapshot.targetRecordId}" not found.`
            : error.message
        );
      }
      throw error;
    }

    if (
      liveState.enabled !== afterState.enabled ||
      liveState.rolloutPercent !== afterState.rolloutPercent
    ) {
      throw new RollbackError(
        409,
        "State has drifted since this action; roll back newer actions first."
      );
    }

    parsedPairs.push({ snapshot, beforeState, afterState });
  }

  const restoredFlags: FeatureFlagSnapshot[] = [];
  for (const pair of parsedPairs) {
    try {
      const restored = await featureFlagAdapter.compensate(
        {
          key: pair.snapshot.targetRecordId,
          enabled: pair.beforeState.enabled,
          rolloutPercent: pair.beforeState.rolloutPercent,
        },
        pair.beforeState,
        pair.afterState
      );
      restoredFlags.push(restored);
    } catch (error) {
      if (error instanceof ConnectorUpstreamError) {
        throw new RollbackError(error.statusCode, error.message);
      }
      throw error;
    }
  }

  const claimed = await prisma.actionLog.updateMany({
    where: {
      id: actionLog.id,
      decision: "ALLOWED",
      reversibility: "REVERSIBLE",
      rolledBack: false,
    },
    data: { rolledBack: true },
  });

  if (claimed.count === 0) {
    throw new RollbackError(
      409,
      `ActionLog "${actionLog.id}" has already been rolled back.`
    );
  }

  return {
    updatedLog: { ...actionLog, rolledBack: true },
    restoredTransactions: [] as MockTransaction[],
    restoredFlags,
  };
}

async function restoreActionLogInTxWrapper(actionLogId: string) {
  return prisma.$transaction(async (tx) => {
    const actionLog = await tx.actionLog.findUnique({
      where: { id: actionLogId },
      include: { snapshots: true },
    });

    if (!actionLog) {
      throw new RollbackError(404, `ActionLog "${actionLogId}" not found.`);
    }

    validateRollbackEligible(actionLog);
    return restoreActionLogInTx(tx, actionLog);
  });
}

export async function rollbackActionById(actionLogId: string) {
  const lookup = await prisma.actionLog.findUnique({
    where: { id: actionLogId },
    select: { id: true, agentId: true },
  });

  if (!lookup) {
    throw new RollbackError(404, `ActionLog "${actionLogId}" not found.`);
  }

  return serializeAgentEvaluation(lookup.agentId, async () => {
    const actionLog = await prisma.actionLog.findUnique({
      where: { id: actionLogId },
      include: { snapshots: true },
    });

    if (!actionLog) {
      throw new RollbackError(404, `ActionLog "${actionLogId}" not found.`);
    }

    validateRollbackEligible(actionLog);

    const hasRemoteFlagSnapshot = actionLog.snapshots.some(
      (snap) => snap.targetTable === "MockFeatureFlag"
    );

    if (hasRemoteFlagSnapshot) {
      return restoreRemoteConnectorActionLog(actionLog);
    }

    return restoreActionLogInTxWrapper(actionLogId);
  });
}

export async function rollbackAllForAgent(agentId: string) {
  return serializeAgentEvaluation(agentId, async () => {
    const logs = await prisma.actionLog.findMany({
      where: {
        agentId,
        decision: "ALLOWED",
        rolledBack: false,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { snapshots: true },
    });

    const reversibleLogs = logs.filter(
      (log) => log.reversibility === "REVERSIBLE"
    );
    const nonReversibleLogs = logs.filter(
      (log) => log.reversibility !== "REVERSIBLE"
    );

    if (reversibleLogs.length === 0 && nonReversibleLogs.length > 0) {
      throw new RollbackError(
        400,
        "Action is NON_REVERSIBLE; payment refunds cannot be rolled back."
      );
    }

    const actionLogIds: string[] = [];
    const restoredMap = new Map<string, MockTransaction>();
    const restoredFlagsMap = new Map<string, FeatureFlagSnapshot>();
    const failed: Array<{ actionLogId: string; error: string }> = [];

    for (const log of reversibleLogs) {
      try {
        const hasRemoteFlagSnapshot = log.snapshots.some(
          (snap) => snap.targetTable === "MockFeatureFlag"
        );
        const res = hasRemoteFlagSnapshot
          ? await restoreRemoteConnectorActionLog(log)
          : await prisma.$transaction((tx) => restoreActionLogInTx(tx, log));

        actionLogIds.push(log.id);
        for (const txn of res.restoredTransactions) {
          restoredMap.set(txn.id, txn);
        }
        for (const flag of res.restoredFlags) {
          restoredFlagsMap.set(flag.key, flag);
        }
      } catch (error) {
        failed.push({
          actionLogId: log.id,
          error:
            error instanceof Error
              ? error.message
              : "Unexpected error rolling back action.",
        });
      }
    }

    return {
      agentId,
      rolledBackCount: actionLogIds.length,
      actionLogIds,
      restoredTransactions: Array.from(restoredMap.values()),
      restoredFlags: Array.from(restoredFlagsMap.values()),
      failed,
    };
  });
}
