import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { POST as mockRefundPost } from "@/app/api/mock-stripe/refund/route";
import { GET as mockTransactionGet } from "@/app/api/mock-stripe/transactions/[id]/route";
import { prisma } from "@/lib/db";
import { getExpectedUpstreamSecret } from "./auth";

describe("mock-stripe isolated HTTP provider", () => {
  const createdTxnIds: string[] = [];

  function newId(prefix: string) {
    return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }

  function authSecret(): string {
    return getExpectedUpstreamSecret() ?? "rg_upstream_dev_secret";
  }

  afterEach(async () => {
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

  it("rejects unauthenticated requests with 401 on refund and transaction endpoints", async () => {
    const txnId = newId("txn_auth");
    createdTxnIds.push(txnId);

    await prisma.mockTransaction.create({
      data: {
        id: txnId,
        customerEmail: "auth@test.io",
        amountCents: 6000,
        status: "PAID",
      },
    });

    const unauthRefund = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": newId("idem"),
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 2500 }),
      })
    );
    expect(unauthRefund.status).toBe(401);

    const wrongSecretRefund = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer wrong_secret",
          "Idempotency-Key": newId("idem"),
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 2500 }),
      })
    );
    expect(wrongSecretRefund.status).toBe(401);

    const unauthGet = await mockTransactionGet(
      new Request(`http://localhost:3000/api/mock-stripe/transactions/${txnId}`),
      { params: Promise.resolve({ id: txnId }) }
    );
    expect(unauthGet.status).toBe(401);
  });

  it("accumulates partial refunds, rejects over-refunds (400), and rejects fully refunded targets (409)", async () => {
    const txnId = newId("txn_partial");
    createdTxnIds.push(txnId);

    await prisma.mockTransaction.create({
      data: {
        id: txnId,
        customerEmail: "partial@test.io",
        amountCents: 6000,
        status: "PAID",
      },
    });

    const res1 = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authSecret()}`,
          "Idempotency-Key": newId("idem"),
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 2500 }),
      })
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      transaction: { status: string; refundedCents: number; refunds: unknown[] };
    };
    expect(body1.transaction.status).toBe("PARTIALLY_REFUNDED");
    expect(body1.transaction.refundedCents).toBe(2500);
    expect(body1.transaction.refunds).toHaveLength(1);

    // Over-refund against remaining balance ($35 left, request $40)
    const overRes = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authSecret()}`,
          "Idempotency-Key": newId("idem"),
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 4000 }),
      })
    );
    expect(overRes.status).toBe(400);

    // Finalize remaining $35
    const res2 = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authSecret()}`,
          "Idempotency-Key": newId("idem"),
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 3500 }),
      })
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as {
      transaction: { status: string; refundedCents: number; refunds: unknown[] };
    };
    expect(body2.transaction.status).toBe("REFUNDED");
    expect(body2.transaction.refundedCents).toBe(6000);
    expect(body2.transaction.refunds).toHaveLength(2);

    // Attempting another refund on fully refunded transaction returns 409
    const fullRes = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authSecret()}`,
          "Idempotency-Key": newId("idem"),
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 500 }),
      })
    );
    expect(fullRes.status).toBe(409);

    // Authenticated GET returns full refund ledger
    const getRes = await mockTransactionGet(
      new Request(`http://localhost:3000/api/mock-stripe/transactions/${txnId}`, {
        headers: { Authorization: `Bearer ${authSecret()}` },
      }),
      { params: Promise.resolve({ id: txnId }) }
    );
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      transaction: { refunds: unknown[] };
    };
    expect(getBody.transaction.refunds).toHaveLength(2);
  });

  it("replays the same Idempotency-Key without double-refunding", async () => {
    const txnId = newId("txn_idem");
    const idemKey = newId("idem");
    createdTxnIds.push(txnId);

    await prisma.mockTransaction.create({
      data: {
        id: txnId,
        customerEmail: "idem@test.io",
        amountCents: 6000,
        status: "PAID",
      },
    });

    const first = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authSecret()}`,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 2500 }),
      })
    );
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      idempotentReplay: boolean;
      refund: { id: string };
      transaction: { refundedCents: number };
    };
    expect(firstBody.idempotentReplay).toBe(false);

    const replay = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authSecret()}`,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 2500 }),
      })
    );
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as {
      idempotentReplay: boolean;
      refund: { id: string };
      transaction: { refundedCents: number; status: string };
    };
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.refund.id).toBe(firstBody.refund.id);
    expect(replayBody.transaction.refundedCents).toBe(2500);
    expect(replayBody.transaction.status).toBe("PARTIALLY_REFUNDED");

    const refundCount = await prisma.mockRefund.count({
      where: { transactionId: txnId },
    });
    expect(refundCount).toBe(1);

    // Same key with mismatched payload must fail with 409
    const mismatch = await mockRefundPost(
      new Request("http://localhost:3000/api/mock-stripe/refund", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authSecret()}`,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({ transactionId: txnId, amountCents: 1000 }),
      })
    );
    expect(mismatch.status).toBe(409);
  });
});
