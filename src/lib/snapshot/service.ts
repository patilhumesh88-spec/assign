import type { ActionLog, MockTransaction, Prisma, StateSnapshot } from "@prisma/client";
import { prisma } from "@/lib/db";
import { TransactionSnapshotSchema } from "./schemas";

type ActionLogWithSnapshots = ActionLog & { snapshots: StateSnapshot[] };

const globalForLock = globalThis as typeof globalThis & {
  __rewindGuardAgentLocks?: Map<string, Promise<void>>;
};

const agentLocks =
  globalForLock.__rewindGuardAgentLocks ??
  (globalForLock.__rewindGuardAgentLocks = new Map());

/**
 * Serializes proxy evaluation and snapshot logging per agentId so concurrent
 * calls observe deterministic rate-limit counts in SQLite.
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
  if (actionLog.snapshots.length === 0) {
    throw new RollbackError(
      409,
      `ActionLog "${actionLog.id}" has no StateSnapshot to restore.`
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

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(snapshot.beforeStateJson);
    } catch {
      throw new RollbackError(
        500,
        `Invalid JSON in StateSnapshot "${snapshot.id}".`
      );
    }

    const parsed = TransactionSnapshotSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new RollbackError(
        500,
        `Corrupted StateSnapshot "${snapshot.id}" schema.`
      );
    }

    const restored = await tx.mockTransaction.update({
      where: { id: snapshot.targetRecordId },
      data: {
        customerEmail: parsed.data.customerEmail,
        amountCents: parsed.data.amountCents,
        status: parsed.data.status,
      },
    });
    restoredTransactions.push(restored);
  }

  const updatedLog = await tx.actionLog.update({
    where: { id: actionLog.id },
    data: { rolledBack: true },
    include: { snapshots: true },
  });

  return { updatedLog, restoredTransactions };
}

export async function rollbackActionById(actionLogId: string) {
  const actionLog = await prisma.actionLog.findUnique({
    where: { id: actionLogId },
    include: { snapshots: true },
  });

  if (!actionLog) {
    throw new RollbackError(404, `ActionLog "${actionLogId}" not found.`);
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
      `ActionLog "${actionLogId}" has already been rolled back.`
    );
  }

  return prisma.$transaction((tx) => restoreActionLogInTx(tx, actionLog));
}

export async function rollbackAllForAgent(agentId: string) {
  return prisma.$transaction(async (tx) => {
    const logs = await tx.actionLog.findMany({
      where: {
        agentId,
        decision: "ALLOWED",
        rolledBack: false,
      },
      orderBy: { createdAt: "desc" },
      include: { snapshots: true },
    });

    const actionLogIds: string[] = [];
    const restoredMap = new Map<string, MockTransaction>();

    for (const log of logs) {
      const { restoredTransactions } = await restoreActionLogInTx(tx, log);
      actionLogIds.push(log.id);
      for (const txn of restoredTransactions) {
        restoredMap.set(txn.id, txn);
      }
    }

    return {
      agentId,
      rolledBackCount: actionLogIds.length,
      actionLogIds,
      restoredTransactions: Array.from(restoredMap.values()),
    };
  });
}
