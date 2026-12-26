import { z } from "zod";

export const EnforcementModeSchema = z.enum(["ENFORCE", "SHADOW"]);
export type EnforcementMode = z.infer<typeof EnforcementModeSchema>;

export const PolicyDecisionSchema = z.enum([
  "ALLOWED",
  "PENDING_APPROVAL",
  "BLOCKED_KILL_SWITCH",
  "BLOCKED_POLICY",
  "BLOCKED_LOOP",
  "BLOCKED_BUDGET",
]);

export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;

const maxRefundCentsField = z
  .number()
  .int()
  .min(0, "Max refund cap cannot be negative")
  .max(100_000_000, "Max refund cap is unreasonably large");

const maxActionsPerMinuteField = z
  .number()
  .int()
  .min(1, "Rate limit must be at least 1 action/min")
  .max(1000, "Rate limit cannot exceed 1000 actions/min");

const maxRollingSpendCentsField = z
  .number()
  .int()
  .min(0, "Rolling spend cap cannot be negative")
  .max(500_000_000, "Rolling spend cap is unreasonably large");

const rollingWindowMinutesField = z
  .number()
  .int()
  .min(1, "Rolling window must be at least 1 minute")
  .max(1440, "Rolling window cannot exceed 1440 minutes");

export const PolicyRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  maxRefundCents: z.number().int().nonnegative(),
  hardBlockRefundCents: z.number().int().nonnegative().optional(),
  maxActionsPerMinute: z.number().int().positive(),
  maxRollingSpendCents: z.number().int().nonnegative(),
  rollingWindowMinutes: z.number().int().positive(),
  enforcementMode: z.string().optional(),
  globalKillSwitch: z.boolean(),
  active: z.boolean(),
});

export type PolicyRuleData = z.infer<typeof PolicyRuleSchema>;

export const PolicyUpdateSchema = z
  .object({
    maxRefundCents: maxRefundCentsField,
    hardBlockRefundCents: maxRefundCentsField.optional(),
    maxActionsPerMinute: maxActionsPerMinuteField,
    maxRollingSpendCents: maxRollingSpendCentsField.optional(),
    rollingWindowMinutes: rollingWindowMinutesField.optional(),
    enforcementMode: EnforcementModeSchema.optional(),
  })
  .refine(
    (val) =>
      val.hardBlockRefundCents === undefined ||
      val.hardBlockRefundCents >= val.maxRefundCents,
    {
      message: "Hard block cap cannot be lower than auto-approve cap",
      path: ["hardBlockRefundCents"],
    }
  );

export type PolicyUpdateInput = z.infer<typeof PolicyUpdateSchema>;

export const PolicyReplayRequestSchema = z
  .object({
    maxRefundCents: maxRefundCentsField,
    hardBlockRefundCents: maxRefundCentsField.optional(),
    maxActionsPerMinute: maxActionsPerMinuteField,
    maxRollingSpendCents: maxRollingSpendCentsField,
    rollingWindowMinutes: rollingWindowMinutesField,
    lookbackHours: z.number().int().min(1).max(720).default(24),
    agentId: z.string().trim().min(1).max(128).optional(),
  })
  .refine(
    (val) =>
      val.hardBlockRefundCents === undefined ||
      val.hardBlockRefundCents >= val.maxRefundCents,
    {
      message: "Hard block cap cannot be lower than auto-approve cap",
      path: ["hardBlockRefundCents"],
    }
  );

export type PolicyReplayRequest = z.infer<typeof PolicyReplayRequestSchema>;

export const ApprovalDecisionRequestSchema = z.object({
  action: z.enum(["APPROVE", "REJECT"]),
  reviewNote: z.string().trim().max(500).optional(),
});

export type ApprovalDecisionRequest = z.infer<
  typeof ApprovalDecisionRequestSchema
>;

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
