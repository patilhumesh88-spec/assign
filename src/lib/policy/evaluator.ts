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
  burstExceeded: boolean;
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
 * Pure deterministic pre-check shared by both monetary refunds and non-monetary
 * reversible tool connectors (kill switches, active rule, 60s rate & burst caps).
 */
export function evaluateAgentGatePolicy(input: {
  agentId: string;
  agentKilled?: boolean;
  rule: PolicyRuleData | null;
  recentActionTimestamps: Date[];
  totalRequestsInWindow?: number;
  now?: Date;
}): {
  allowed: boolean;
  decision?: "BLOCKED_KILL_SWITCH" | "BLOCKED_POLICY" | "BLOCKED_LOOP";
  burstExceeded: boolean;
  internalReason: string;
  publicReason: string;
  recentActionsInWindow: number;
} {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const windowStartMs = nowMs - RATE_LIMIT_WINDOW_MS;

  const recentActionsInWindow = input.recentActionTimestamps.filter((ts) => {
    const ms = ts.getTime();
    return ms >= windowStartMs && ms <= nowMs;
  }).length;

  const totalRequestsInWindow =
    input.totalRequestsInWindow ?? recentActionsInWindow;

  if (input.rule?.globalKillSwitch) {
    return {
      allowed: false,
      decision: "BLOCKED_KILL_SWITCH",
      burstExceeded: false,
      internalReason: "Global emergency kill switch is active.",
      publicReason: "Execution halted by emergency kill switch.",
      recentActionsInWindow,
    };
  }

  if (input.agentKilled) {
    return {
      allowed: false,
      decision: "BLOCKED_KILL_SWITCH",
      burstExceeded: false,
      internalReason: `Agent "${input.agentId}" emergency kill switch is active.`,
      publicReason: "Execution halted by emergency kill switch.",
      recentActionsInWindow,
    };
  }

  if (!input.rule || !input.rule.active) {
    return {
      allowed: false,
      decision: "BLOCKED_POLICY",
      burstExceeded: false,
      internalReason: "No active policy rule configured; failing closed.",
      publicReason: "Action blocked by execution policy.",
      recentActionsInWindow,
    };
  }

  const maxTotalRequestsPerMinute = getMaxTotalRequestsPerMinute(
    input.rule.maxActionsPerMinute
  );
  const actionLimitExceeded =
    recentActionsInWindow >= input.rule.maxActionsPerMinute;
  const burstExceeded = totalRequestsInWindow >= maxTotalRequestsPerMinute;
  if (actionLimitExceeded || burstExceeded) {
    return {
      allowed: false,
      decision: "BLOCKED_LOOP",
      burstExceeded,
      internalReason: burstExceeded
        ? `Agent "${input.agentId}" reached anti-enumeration burst limit (${totalRequestsInWindow}/${maxTotalRequestsPerMinute} total requests in 60s).`
        : `Agent "${input.agentId}" reached ${recentActionsInWindow}/${input.rule.maxActionsPerMinute} actions within the last 60s (loop circuit breaker tripped).`,
      publicReason: "Rate limit exceeded; retry later.",
      recentActionsInWindow,
    };
  }

  return {
    allowed: true,
    burstExceeded: false,
    internalReason: "Gate checks passed.",
    publicReason: "Allowed.",
    recentActionsInWindow,
  };
}

/**
 * Pure deterministic guardrail evaluator.
 * Evaluates kill switches, rule presence, amount validity, 60s loop & anti-enumeration
 * burst breakers, hard-block cap, rolling spend budget, and auto-approve vs approval band.
 */
export function evaluateRefundPolicy(
  input: EvaluatePolicyInput
): PolicyEvaluationResult {
  const gate = evaluateAgentGatePolicy({
    agentId: input.agentId,
    agentKilled: input.agentKilled,
    rule: input.rule,
    recentActionTimestamps: input.recentActionTimestamps,
    totalRequestsInWindow: input.totalRequestsInWindow,
    now: input.now,
  });

  const projectedRollingSpendCents =
    input.recentAllowedSpendCents +
    (Number.isFinite(input.amountCents) ? input.amountCents : 0);

  if (!gate.allowed || !input.rule) {
    return {
      allowed: false,
      decision: gate.decision ?? "BLOCKED_POLICY",
      burstExceeded: gate.burstExceeded,
      internalReason: gate.internalReason,
      publicReason: gate.publicReason,
      recentActionsInWindow: gate.recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    return {
      allowed: false,
      decision: "BLOCKED_POLICY",
      burstExceeded: false,
      internalReason: "Refund amount must be a positive integer in cents.",
      publicReason: "Invalid refund amount.",
      recentActionsInWindow: gate.recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  const hardCap = Math.max(
    input.rule.maxRefundCents,
    input.rule.hardBlockRefundCents ?? input.rule.maxRefundCents
  );

  if (input.amountCents > hardCap) {
    return {
      allowed: false,
      decision: "BLOCKED_POLICY",
      burstExceeded: false,
      internalReason: `Refund ${formatUsd(input.amountCents)} exceeds active hard-block cap of ${formatUsd(hardCap)}.`,
      publicReason:
        "Refund request exceeds authorized single-transaction policy limit.",
      recentActionsInWindow: gate.recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  if (projectedRollingSpendCents > input.rule.maxRollingSpendCents) {
    return {
      allowed: false,
      decision: "BLOCKED_BUDGET",
      burstExceeded: false,
      internalReason: `Refund ${formatUsd(input.amountCents)} pushes rolling ${input.rule.rollingWindowMinutes}m spend to ${formatUsd(projectedRollingSpendCents)}, exceeding budget of ${formatUsd(input.rule.maxRollingSpendCents)}.`,
      publicReason:
        "Refund request exceeds cumulative rolling spend budget.",
      recentActionsInWindow: gate.recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  if (input.amountCents > input.rule.maxRefundCents) {
    return {
      allowed: false,
      decision: "PENDING_APPROVAL",
      burstExceeded: false,
      internalReason: `Refund ${formatUsd(input.amountCents)} exceeds auto-approve cap of ${formatUsd(input.rule.maxRefundCents)} (<= hard-block cap ${formatUsd(hardCap)}); escalated for human approval.`,
      publicReason: "Refund requires human operator approval.",
      recentActionsInWindow: gate.recentActionsInWindow,
      projectedRollingSpendCents,
    };
  }

  return {
    allowed: true,
    decision: "ALLOWED",
    burstExceeded: false,
    internalReason: `Within policy cap (${formatUsd(input.amountCents)} <= ${formatUsd(input.rule.maxRefundCents)}), rolling ${input.rule.rollingWindowMinutes}m budget (${formatUsd(projectedRollingSpendCents)} <= ${formatUsd(input.rule.maxRollingSpendCents)}), and rate limit (${gate.recentActionsInWindow + 1}/${input.rule.maxActionsPerMinute} in 60s).`,
    publicReason: "Approved by RewindGuard execution policy.",
    recentActionsInWindow: gate.recentActionsInWindow,
    projectedRollingSpendCents,
  };
}
