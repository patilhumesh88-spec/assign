import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { MockRefundRequest } from "@/lib/snapshot/schemas";

export class MockStripeError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "MockStripeError";
  }
}

export interface ExecuteMockRefundInput extends MockRefundRequest {
  idempotencyKey: string;
}

async function resolveIdempotentRefund(
  tx: Prisma.TransactionClient,
  idempotencyKey: string,
  input: ExecuteMockRefundInput
) {
  const existingRefund = await tx.mockRefund.findUnique({
    where: { idempotencyKey },
    include: {
      transaction: {
        include: {
          refunds: { orderBy: { createdAt: "desc" } },
        },
      },
    },
  });

  if (!existingRefund) {
    return null;
  }

  if (
    existingRefund.transactionId !== input.transactionId ||
    existingRefund.amountCents !== input.amountCents
  ) {
    throw new MockStripeError(
      409,
      `Idempotency-Key "${idempotencyKey}" was already used with a different refund payload.`
    );
  }

  return {
    refund: existingRefund,
    transaction: existingRefund.transaction,
    idempotentReplay: true,
  };
}

/**
 * Atomically executes a partial or full refund against the mock Stripe ledger,
 * recording an append-only MockRefund entry and incrementing refundedCents.
 */
export async function executeMockRefund(input: ExecuteMockRefundInput) {
  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new MockStripeError(400, "Idempotency-Key header is required.");
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const replay = await resolveIdempotentRefund(tx, idempotencyKey, input);
      if (replay) return replay;

      const existing = await tx.mockTransaction.findUnique({
        where: { id: input.transactionId },
      });

      if (!existing) {
        throw new MockStripeError(
          404,
          `MockTransaction "${input.transactionId}" not found`
        );
      }

      const remainingCents = existing.amountCents - existing.refundedCents;
      if (remainingCents <= 0) {
        throw new MockStripeError(
          409,
          `MockTransaction "${input.transactionId}" is already fully refunded`
        );
      }

      if (input.amountCents > remainingCents) {
        throw new MockStripeError(
          400,
          `Refund amount (${input.amountCents} cents) exceeds remaining refundable balance (${remainingCents} cents)`
        );
      }

      const newRefundedCents = existing.refundedCents + input.amountCents;
      const newStatus =
        newRefundedCents === existing.amountCents
          ? "REFUNDED"
          : "PARTIALLY_REFUNDED";

      const updated = await tx.mockTransaction.updateMany({
        where: {
          id: existing.id,
          refundedCents: existing.refundedCents,
        },
        data: {
          refundedCents: newRefundedCents,
          status: newStatus,
        },
      });

      if (updated.count === 0) {
        throw new MockStripeError(
          409,
          `Concurrent update on MockTransaction "${existing.id}"; retry with the same Idempotency-Key`
        );
      }

      const refund = await tx.mockRefund.create({
        data: {
          transactionId: existing.id,
          amountCents: input.amountCents,
          idempotencyKey,
        },
      });

      const transaction = await tx.mockTransaction.findUniqueOrThrow({
        where: { id: existing.id },
        include: {
          refunds: { orderBy: { createdAt: "desc" } },
        },
      });

      return {
        refund,
        transaction,
        idempotentReplay: false,
      };
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const replay = await prisma.$transaction((tx) =>
        resolveIdempotentRefund(tx, idempotencyKey, input)
      );
      if (replay) return replay;
    }
    throw error;
  }
}

export async function getMockTransactionById(transactionId: string) {
  return prisma.mockTransaction.findUnique({
    where: { id: transactionId },
    include: {
      refunds: { orderBy: { createdAt: "desc" } },
    },
  });
}
