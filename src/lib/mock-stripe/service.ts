import { prisma } from "@/lib/db";
import type { MockRefundRequest } from "@/lib/snapshot/schemas";

/**
 * Simulates executing a refund mutation against the mock Stripe target store.
 */
export async function executeMockRefund(input: MockRefundRequest) {
  const existing = await prisma.mockTransaction.findUnique({
    where: { id: input.transactionId },
  });

  if (!existing) {
    return null;
  }

  return prisma.mockTransaction.update({
    where: { id: input.transactionId },
    data: { status: "REFUNDED" },
  });
}
