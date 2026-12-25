import { z } from "zod";

export const TransactionStatusSchema = z.enum([
  "PAID",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
]);
export type TransactionStatus = z.infer<typeof TransactionStatusSchema>;

export const TransactionSnapshotSchema = z.object({
  id: z.string().min(1),
  customerEmail: z.string().email(),
  amountCents: z.number().int().nonnegative(),
  currency: z.string().min(1).optional(),
  refundedCents: z.number().int().nonnegative().optional(),
  status: TransactionStatusSchema,
  updatedAt: z.string().optional(),
});
export type TransactionSnapshot = z.infer<typeof TransactionSnapshotSchema>;

export const MockRefundRequestSchema = z.object({
  transactionId: z.string().trim().min(1, "transactionId is required"),
  amountCents: z
    .number()
    .int()
    .positive("amountCents must be a positive integer"),
});
export type MockRefundRequest = z.infer<typeof MockRefundRequestSchema>;

export const ProxyRefundRequestSchema = MockRefundRequestSchema.extend({
  customerEmail: z
    .string()
    .trim()
    .email("Valid customerEmail is required for ownership verification"),
  currency: z
    .string()
    .trim()
    .min(3)
    .max(10)
    .transform((val) => val.toUpperCase())
    .default("USD"),
});
export type ProxyRefundRequest = z.infer<typeof ProxyRefundRequestSchema>;

export const RollbackBatchRequestSchema = z.object({
  agentId: z.string().trim().min(1, "agentId is required"),
});
export type RollbackBatchRequest = z.infer<typeof RollbackBatchRequestSchema>;
