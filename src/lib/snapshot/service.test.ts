import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  RollbackError,
  rollbackActionById,
  rollbackAllForAgent,
} from "./service";

describe("snapshot rollback service", () => {
  const createdTxnIds: string[] = [];
  const createdAgentIds: string[] = [];

  function newId(prefix: string) {
    return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }

  afterEach(async () => {
    if (createdAgentIds.length > 0) {
      await prisma.actionLog.deleteMany({
        where: { agentId: { in: createdAgentIds } },
      });
      createdAgentIds.length = 0;
    }
    if (createdTxnIds.length > 0) {
      await prisma.mockTransaction.deleteMany({
        where: { id: { in: createdTxnIds } },
      });
      createdTxnIds.length = 0;
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("rejects incomplete snapshots missing afterStateJson with 409", async () => {
    const txnId = newId("txn_test");
    const agentId = newId("agent_test");
    createdTxnIds.push(txnId);
    createdAgentIds.push(agentId);

    const txn = await prisma.mockTransaction.create({
      data: {
        id: txnId,
        customerEmail: "incomplete@test.io",
        amountCents: 4500,
        status: "REFUNDED",
      },
    });

    const log = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/refund",
        payloadJson: JSON.stringify({ agentId, transactionId: txnId, amountCents: 4500 }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "test",
        rolledBack: false,
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: txnId,
            beforeStateJson: JSON.stringify({
              id: txn.id,
              customerEmail: txn.customerEmail,
              amountCents: 4500,
              status: "PAID",
            }),
            afterStateJson: null,
          },
        },
      },
    });

    await expect(rollbackActionById(log.id)).rejects.toMatchObject({
      name: "RollbackError",
      statusCode: 409,
    });

    const unchangedLog = await prisma.actionLog.findUniqueOrThrow({
      where: { id: log.id },
    });
    expect(unchangedLog.rolledBack).toBe(false);
  });

  it("rejects sequential and concurrent double-rollbacks with 409", async () => {
    const txnId1 = newId("txn_test");
    const txnId2 = newId("txn_test");
    const agentId = newId("agent_test");
    createdTxnIds.push(txnId1, txnId2);
    createdAgentIds.push(agentId);

    await prisma.mockTransaction.createMany({
      data: [
        {
          id: txnId1,
          customerEmail: "double1@test.io",
          amountCents: 4500,
          status: "REFUNDED",
        },
        {
          id: txnId2,
          customerEmail: "double2@test.io",
          amountCents: 5500,
          status: "REFUNDED",
        },
      ],
    });

    const log1 = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/refund",
        payloadJson: JSON.stringify({ agentId, transactionId: txnId1, amountCents: 4500 }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "test",
        rolledBack: false,
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: txnId1,
            beforeStateJson: JSON.stringify({
              id: txnId1,
              customerEmail: "double1@test.io",
              amountCents: 4500,
              status: "PAID",
            }),
            afterStateJson: JSON.stringify({
              id: txnId1,
              customerEmail: "double1@test.io",
              amountCents: 4500,
              status: "REFUNDED",
            }),
          },
        },
      },
    });

    const first = await rollbackActionById(log1.id);
    expect(first.updatedLog.rolledBack).toBe(true);
    expect(first.restoredTransactions[0]?.status).toBe("PAID");

    await expect(rollbackActionById(log1.id)).rejects.toMatchObject({
      name: "RollbackError",
      statusCode: 409,
    });

    const log2 = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/refund",
        payloadJson: JSON.stringify({ agentId, transactionId: txnId2, amountCents: 5500 }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "test",
        rolledBack: false,
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: txnId2,
            beforeStateJson: JSON.stringify({
              id: txnId2,
              customerEmail: "double2@test.io",
              amountCents: 5500,
              status: "PAID",
            }),
            afterStateJson: JSON.stringify({
              id: txnId2,
              customerEmail: "double2@test.io",
              amountCents: 5500,
              status: "REFUNDED",
            }),
          },
        },
      },
    });

    const settled = await Promise.allSettled([
      rollbackActionById(log2.id),
      rollbackActionById(log2.id),
    ]);
    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    const rejected = settled.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0]?.status === "rejected") {
      expect(rejected[0].reason).toBeInstanceOf(RollbackError);
      expect((rejected[0].reason as RollbackError).statusCode).toBe(409);
    }
  });

  it("rejects out-of-order rollback with 409 when state has drifted", async () => {
    const txnId = newId("txn_test");
    const agentId = newId("agent_test");
    createdTxnIds.push(txnId);
    createdAgentIds.push(agentId);

    // Current DB row has drifted (e.g., modified by a newer action)
    await prisma.mockTransaction.create({
      data: {
        id: txnId,
        customerEmail: "drift@test.io",
        amountCents: 3000,
        status: "REFUNDED",
      },
    });

    const olderLog = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/refund",
        payloadJson: JSON.stringify({ agentId, transactionId: txnId, amountCents: 4500 }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "older mutation",
        rolledBack: false,
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: txnId,
            beforeStateJson: JSON.stringify({
              id: txnId,
              customerEmail: "drift@test.io",
              amountCents: 4500,
              status: "PAID",
            }),
            afterStateJson: JSON.stringify({
              id: txnId,
              customerEmail: "drift@test.io",
              amountCents: 4500,
              status: "PAID",
            }),
          },
        },
      },
    });

    await expect(rollbackActionById(olderLog.id)).rejects.toMatchObject({
      name: "RollbackError",
      statusCode: 409,
      message: "State has drifted since this action; roll back newer actions first.",
    });

    const logAfterAttempt = await prisma.actionLog.findUniqueOrThrow({
      where: { id: olderLog.id },
    });
    expect(logAfterAttempt.rolledBack).toBe(false);
  });

  it("executes batch rollback newest-first and restores original PAID state", async () => {
    const txnA = newId("txn_test");
    const txnB = newId("txn_test");
    const agentId = newId("agent_test");
    createdTxnIds.push(txnA, txnB);
    createdAgentIds.push(agentId);

    await prisma.mockTransaction.createMany({
      data: [
        {
          id: txnA,
          customerEmail: "batcha@test.io",
          amountCents: 3000,
          status: "REFUNDED",
        },
        {
          id: txnB,
          customerEmail: "batchb@test.io",
          amountCents: 6000,
          status: "REFUNDED",
        },
      ],
    });

    const t1 = new Date("2026-12-25T10:00:00.000Z");
    const t2 = new Date("2026-12-25T10:00:01.000Z");
    const t3 = new Date("2026-12-25T10:00:02.000Z");

    // Step 1 on txnA: amount 4500 -> 3000 (still PAID)
    const log1 = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/refund",
        payloadJson: JSON.stringify({ agentId, transactionId: txnA, amountCents: 1500 }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "step 1",
        rolledBack: false,
        createdAt: t1,
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: txnA,
            beforeStateJson: JSON.stringify({
              id: txnA,
              customerEmail: "batcha@test.io",
              amountCents: 4500,
              status: "PAID",
            }),
            afterStateJson: JSON.stringify({
              id: txnA,
              customerEmail: "batcha@test.io",
              amountCents: 3000,
              status: "PAID",
            }),
          },
        },
      },
    });

    // Step 2 on txnA: status PAID -> REFUNDED at amount 3000
    const log2 = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/refund",
        payloadJson: JSON.stringify({ agentId, transactionId: txnA, amountCents: 3000 }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "step 2",
        rolledBack: false,
        createdAt: t2,
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: txnA,
            beforeStateJson: JSON.stringify({
              id: txnA,
              customerEmail: "batcha@test.io",
              amountCents: 3000,
              status: "PAID",
            }),
            afterStateJson: JSON.stringify({
              id: txnA,
              customerEmail: "batcha@test.io",
              amountCents: 3000,
              status: "REFUNDED",
            }),
          },
        },
      },
    });

    // Step 3 on txnB: status PAID -> REFUNDED
    const log3 = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/refund",
        payloadJson: JSON.stringify({ agentId, transactionId: txnB, amountCents: 6000 }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "step 3",
        rolledBack: false,
        createdAt: t3,
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: txnB,
            beforeStateJson: JSON.stringify({
              id: txnB,
              customerEmail: "batchb@test.io",
              amountCents: 6000,
              status: "PAID",
            }),
            afterStateJson: JSON.stringify({
              id: txnB,
              customerEmail: "batchb@test.io",
              amountCents: 6000,
              status: "REFUNDED",
            }),
          },
        },
      },
    });

    const result = await rollbackAllForAgent(agentId);

    expect(result.rolledBackCount).toBe(3);
    expect(result.actionLogIds).toEqual([log3.id, log2.id, log1.id]);

    const [restoredA, restoredB] = await Promise.all([
      prisma.mockTransaction.findUniqueOrThrow({ where: { id: txnA } }),
      prisma.mockTransaction.findUniqueOrThrow({ where: { id: txnB } }),
    ]);

    expect(restoredA.status).toBe("PAID");
    expect(restoredA.amountCents).toBe(4500);
    expect(restoredB.status).toBe("PAID");
    expect(restoredB.amountCents).toBe(6000);
  });

  it("rejects rollback attempts on NON_REVERSIBLE payment actions with 400", async () => {
    const txnId = newId("txn_test");
    const agentId = newId("agent_test");
    createdTxnIds.push(txnId);
    createdAgentIds.push(agentId);

    await prisma.mockTransaction.create({
      data: {
        id: txnId,
        customerEmail: "nonrev@test.io",
        amountCents: 6000,
        refundedCents: 2500,
        status: "PARTIALLY_REFUNDED",
      },
    });

    const paymentLog = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/refund",
        payloadJson: JSON.stringify({
          agentId,
          transactionId: txnId,
          amountCents: 2500,
        }),
        decision: "ALLOWED",
        reversibility: "NON_REVERSIBLE",
        upstreamStatus: 200,
        upstreamRefundId: "ref_nonrev_123",
        reason: "Within policy cap",
        rolledBack: false,
      },
    });

    await expect(rollbackActionById(paymentLog.id)).rejects.toMatchObject({
      name: "RollbackError",
      statusCode: 400,
      message: "Action is NON_REVERSIBLE; payment refunds cannot be rolled back.",
    });

    await expect(rollbackAllForAgent(agentId)).rejects.toMatchObject({
      name: "RollbackError",
      statusCode: 400,
      message: "Action is NON_REVERSIBLE; payment refunds cannot be rolled back.",
    });

    const txnAfter = await prisma.mockTransaction.findUniqueOrThrow({
      where: { id: txnId },
    });
    expect(txnAfter.status).toBe("PARTIALLY_REFUNDED");
    expect(txnAfter.refundedCents).toBe(2500);
  });

  it("isolates per-item batch rollback failures so one drifted row does not abort valid rollbacks", async () => {
    const driftedTxn = newId("txn_test");
    const validTxn = newId("txn_test");
    const agentId = newId("agent_test");
    createdTxnIds.push(driftedTxn, validTxn);
    createdAgentIds.push(agentId);

    await prisma.mockTransaction.createMany({
      data: [
        {
          id: driftedTxn,
          customerEmail: "drifted@test.io",
          amountCents: 3000,
          status: "REFUNDED",
        },
        {
          id: validTxn,
          customerEmail: "valid@test.io",
          amountCents: 5000,
          status: "REFUNDED",
        },
      ],
    });

    const olderValidLog = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/crm",
        payloadJson: JSON.stringify({ transactionId: validTxn }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "valid step",
        rolledBack: false,
        createdAt: new Date("2026-12-25T10:00:00.000Z"),
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: validTxn,
            beforeStateJson: JSON.stringify({
              id: validTxn,
              customerEmail: "valid@test.io",
              amountCents: 5000,
              status: "PAID",
            }),
            afterStateJson: JSON.stringify({
              id: validTxn,
              customerEmail: "valid@test.io",
              amountCents: 5000,
              status: "REFUNDED",
            }),
          },
        },
      },
    });

    const newerDriftedLog = await prisma.actionLog.create({
      data: {
        agentId,
        endpoint: "/api/proxy/crm",
        payloadJson: JSON.stringify({ transactionId: driftedTxn }),
        decision: "ALLOWED",
        reversibility: "REVERSIBLE",
        reason: "drifted step",
        rolledBack: false,
        createdAt: new Date("2026-12-25T10:01:00.000Z"),
        snapshots: {
          create: {
            targetTable: "MockTransaction",
            targetRecordId: driftedTxn,
            beforeStateJson: JSON.stringify({
              id: driftedTxn,
              customerEmail: "drifted@test.io",
              amountCents: 4500,
              status: "PAID",
            }),
            afterStateJson: JSON.stringify({
              id: driftedTxn,
              customerEmail: "drifted@test.io",
              amountCents: 4500,
              status: "PAID",
            }),
          },
        },
      },
    });

    const result = await rollbackAllForAgent(agentId);

    expect(result.rolledBackCount).toBe(1);
    expect(result.actionLogIds).toEqual([olderValidLog.id]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.actionLogId).toBe(newerDriftedLog.id);
    expect(result.failed[0]?.error).toContain("drifted");

    const restoredValid = await prisma.mockTransaction.findUniqueOrThrow({
      where: { id: validTxn },
    });
    expect(restoredValid.status).toBe("PAID");

    const skippedDriftedLog = await prisma.actionLog.findUniqueOrThrow({
      where: { id: newerDriftedLog.id },
    });
    expect(skippedDriftedLog.rolledBack).toBe(false);
  });
});
