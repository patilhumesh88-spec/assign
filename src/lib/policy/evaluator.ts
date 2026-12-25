import type { PolicyDecision, PolicyRuleData } from "./schemas";

export const RATE_LIMIT_WINDOW_MS = 60_000;

export interface EvaluatePolicyInput {
  agentId: string;
  amountCents: number;
  rule: PolicyRuleData | null;
  recentActionTimestamps: Date[];
  now?: Date;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  decision: PolicyDecision;
  reason: string;
  recentActionsInWindow: number;
}

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * Pure deterministic guardrail evaluator.
 * Evaluates active policy presence, refund cap, and trailing 60-second action rate limit.
 */
export function evaluateRefundPolicy(
  input: EvaluatePolicyInput
): PolicyEvaluationResult {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const windowStartMs = nowMs - RATE_LIMIT_WINDOW_MS;

  const recentActionsInWindow = input.recentActionTimestamps.filter((ts) => {
    const ms = ts.getTime();
    return ms >= windowStartMs && ms <= nowMs;
  }).length;

  if (!input.rule || !input.rule.active) {
    return {
      allowed: false,
      decision: "BLOCKED_POLICY",
      reason: "No active policy rule configured; failing closed.",
      recentActionsInWindow,
    };
  }

  if (input.amountCents > input.rule.maxRefundCents) {
    return {
      allowed: false,
      decision: "BLOCKED_POLICY",
      reason: `Refund ${formatUsd(input.amountCents)} exceeds active policy cap of ${formatUsd(input.rule.maxRefundCents)}.`,
      recentActionsInWindow,
    };
  }

  if (recentActionsInWindow >= input.rule.maxActionsPerMinute) {
    return {
      allowed: false,
      decision: "BLOCKED_LOOP",
      reason: `Agent "${input.agentId}" reached ${recentActionsInWindow}/${input.rule.maxActionsPerMinute} actions within the last 60s (loop circuit breaker tripped).`,
      recentActionsInWindow,
    };
  }

  return {
    allowed: true,
    decision: "ALLOWED",
    reason: `Within policy cap (${formatUsd(input.amountCents)} <= ${formatUsd(input.rule.maxRefundCents)}) and rate limit (${recentActionsInWindow + 1}/${input.rule.maxActionsPerMinute} in 60s).`,
    recentActionsInWindow,
  };
}
