import type { PolicyDecision, PolicyRuleData } from "./schemas";

export const RATE_LIMIT_WINDOW_MS = 60_000;

export interface EvaluatePolicyInput {
  agentId: string;
  agentKilled?: boolean;
  amountCents: number;
  rule: PolicyRuleData | null;
  recentActionTimestamps: Date[];
  totalRequestsInWindow?: number;
  recentAllowedSpendCents: number;
  now?: Date;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  decision: PolicyDecision;
  internalReason: string;
  publicReason: string;
  recentActionsInWindow: number;
  projectedRollingSpendCents: number;
}

export function getMaxTotalRequestsPerMinute(
  maxActionsPerMinute: number
): number {
  return Math.max(maxActionsPerMinute * 3, 15);
}

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * Pure deterministic guardrail evaluator.
 * Evaluates kill switches, rule presence, amount validity, 60s loop & anti-enumeration
 * burst breakers, per-call refund cap, and rolling cumulative spend budget.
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

  const totalRequestsInWindow =
    input.totalRequestsInWindow ?? recentActionsInWindow;

  const projectedRollingSpendCents =
    input.recentAllowedSpendCents +
    (Number.isFinite(input.amountCents) ? input.amountCents : 0);

  if (input.rule?.globalKillSwitch) {
    return {
      allowed: false,
      decision: "BLOCKED_KILL_SWITCH",
      internalReason: "Global emergency kill switch is active.",
      publicReason: "Execution halted by emergency kill switch.",
      recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  if (input.agentKilled) {
    return {
      allowed: false,
      decision: "BLOCKED_KILL_SWITCH",
      internalReason: `Agent "${input.agentId}" emergency kill switch is active.`,
      publicReason: "Execution halted by emergency kill switch.",
      recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  if (!input.rule || !input.rule.active) {
    return {
      allowed: false,
      decision: "BLOCKED_POLICY",
      internalReason: "No active policy rule configured; failing closed.",
      publicReason: "Action blocked by execution policy.",
      recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    return {
      allowed: false,
      decision: "BLOCKED_POLICY",
      internalReason: "Refund amount must be a positive integer in cents.",
      publicReason: "Invalid refund amount.",
      recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  const maxTotalRequestsPerMinute = getMaxTotalRequestsPerMinute(
    input.rule.maxActionsPerMinute
  );
  if (
    recentActionsInWindow >= input.rule.maxActionsPerMinute ||
    totalRequestsInWindow >= maxTotalRequestsPerMinute
  ) {
    const isBurstTrip = recentActionsInWindow < input.rule.maxActionsPerMinute;
    return {
      allowed: false,
      decision: "BLOCKED_LOOP",
      internalReason: isBurstTrip
        ? `Agent "${input.agentId}" reached anti-enumeration burst limit (${totalRequestsInWindow}/${maxTotalRequestsPerMinute} total requests in 60s).`
        : `Agent "${input.agentId}" reached ${recentActionsInWindow}/${input.rule.maxActionsPerMinute} actions within the last 60s (loop circuit breaker tripped).`,
      publicReason: "Rate limit exceeded; retry later.",
      recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  if (input.amountCents > input.rule.maxRefundCents) {
    return {
      allowed: false,
      decision: "BLOCKED_POLICY",
      internalReason: `Refund ${formatUsd(input.amountCents)} exceeds active policy cap of ${formatUsd(input.rule.maxRefundCents)}.`,
      publicReason:
        "Refund request exceeds authorized single-transaction policy limit.",
      recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  if (projectedRollingSpendCents > input.rule.maxRollingSpendCents) {
    return {
      allowed: false,
      decision: "BLOCKED_BUDGET",
      internalReason: `Refund ${formatUsd(input.amountCents)} pushes rolling ${input.rule.rollingWindowMinutes}m spend to ${formatUsd(projectedRollingSpendCents)}, exceeding budget of ${formatUsd(input.rule.maxRollingSpendCents)}.`,
      publicReason:
        "Refund request exceeds cumulative rolling spend budget.",
      recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  return {
    allowed: true,
    decision: "ALLOWED",
    internalReason: `Within policy cap (${formatUsd(input.amountCents)} <= ${formatUsd(input.rule.maxRefundCents)}), rolling ${input.rule.rollingWindowMinutes}m budget (${formatUsd(projectedRollingSpendCents)} <= ${formatUsd(input.rule.maxRollingSpendCents)}), and rate limit (${recentActionsInWindow + 1}/${input.rule.maxActionsPerMinute} in 60s).`,
    publicReason: "Approved by RewindGuard execution policy.",
    recentActionsInWindow,
    projectedRollingSpendCents,
  };
}
