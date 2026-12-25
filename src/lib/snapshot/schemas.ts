import { z } from "zod";

export const TransactionStatusSchema = z.enum(["PAID", "REFUNDED"]);
export type TransactionStatus = z.infer<typeof TransactionStatusSchema>;

export const TransactionSnapshotSchema = z.object({
  id: z.string().min(1),
  customerEmail: z.string().email(),
  amountCents: z.number().int().nonnegative(),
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
  agentId: z.string().trim().min(1, "agentId is required").max(120),
});
export type ProxyRefundRequest = z.infer<typeof ProxyRefundRequestSchema>;

export const RollbackBatchRequestSchema = z.object({
  agentId: z.string().trim().min(1, "agentId is required"),
});
export type RollbackBatchRequest = z.infer<typeof RollbackBatchRequestSchema>;
