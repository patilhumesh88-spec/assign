import { z } from "zod";

export const PolicyDecisionSchema = z.enum([
  "ALLOWED",
  "BLOCKED_POLICY",
  "BLOCKED_LOOP",
]);

export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;

export const PolicyRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  maxRefundCents: z.number().int().nonnegative(),
  maxActionsPerMinute: z.number().int().positive(),
  active: z.boolean(),
});

export type PolicyRuleData = z.infer<typeof PolicyRuleSchema>;

export const PolicyUpdateSchema = z.object({
  maxRefundCents: z
    .number()
    .int()
    .min(0, "Max refund cap cannot be negative")
    .max(100_000_000, "Max refund cap is unreasonably large"),
  maxActionsPerMinute: z
    .number()
    .int()
    .min(1, "Rate limit must be at least 1 action/min")
    .max(1000, "Rate limit cannot exceed 1000 actions/min"),
});

export type PolicyUpdateInput = z.infer<typeof PolicyUpdateSchema>;
