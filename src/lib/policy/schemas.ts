import { z } from "zod";

export const PolicyDecisionSchema = z.enum([
  "ALLOWED",
  "BLOCKED_KILL_SWITCH",
  "BLOCKED_POLICY",
  "BLOCKED_LOOP",
  "BLOCKED_BUDGET",
]);

export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;

export const PolicyRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  maxRefundCents: z.number().int().nonnegative(),
  maxActionsPerMinute: z.number().int().positive(),
  maxRollingSpendCents: z.number().int().nonnegative(),
  rollingWindowMinutes: z.number().int().positive(),
  globalKillSwitch: z.boolean(),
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
  maxRollingSpendCents: z
    .number()
    .int()
    .min(0, "Rolling spend cap cannot be negative")
    .max(500_000_000, "Rolling spend cap is unreasonably large")
    .optional(),
  rollingWindowMinutes: z
    .number()
    .int()
    .min(1, "Rolling window must be at least 1 minute")
    .max(1440, "Rolling window cannot exceed 1440 minutes")
    .optional(),
});

export type PolicyUpdateInput = z.infer<typeof PolicyUpdateSchema>;

export const KillSwitchRequestSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("GLOBAL"),
    enabled: z.boolean(),
  }),
  z.object({
    scope: z.literal("AGENT"),
    agentId: z.string().trim().min(1, "agentId is required"),
    enabled: z.boolean(),
  }),
]);

export type KillSwitchRequest = z.infer<typeof KillSwitchRequestSchema>;
