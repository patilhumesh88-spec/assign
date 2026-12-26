import {
  evaluateRefundPolicy,
  RATE_LIMIT_WINDOW_MS,
} from "./evaluator";
import type { PolicyDecision, PolicyRuleData } from "./schemas";

const POLICY_EVALUABLE_DECISIONS = new Set([
  "ALLOWED",
  "SHADOW_WOULD_BLOCK",
  "PENDING_APPROVAL",
  "BLOCKED_POLICY",
  "BLOCKED_BUDGET",
  "BLOCKED_LOOP",
]);

const ACTUALLY_EXECUTED_DECISIONS = new Set([
  "ALLOWED",
  "SHADOW_WOULD_BLOCK",
]);

const RATE_CONSUMING_NON_POLICY_DECISIONS = new Set([
  "UPSTREAM_ERROR",
  "UPSTREAM_TIMEOUT",
  "APPROVED_EXECUTED",
]);

const MAX_CHANGED_SAMPLES = 25;

export interface ReplayCandidateRule {
  maxRefundCents: number;
  hardBlockRefundCents?: number;
  maxActionsPerMinute: number;
  maxRollingSpendCents: number;
  rollingWindowMinutes: number;
}

export interface ReplayableActionLog {
  id: string;
  agentId: string;
  amountCents: number | null;
  decision: string;
  createdAt: Date;
}

export interface PolicyReplayChangedSample {
  logId: string;
  createdAt: string;
  agentId: string;
  amountCents: number;
  actualDecision: string;
  simulatedDecision: PolicyDecision;
  simulatedReason: string;
  changeType: "NEWLY_BLOCKED" | "NEWLY_ALLOWED";
}

export interface PolicyReplayReport {
  totalLogsScanned: number;
  policyEvaluatedCount: number;
  skippedNonPolicyCount: number;
  newlyBlockedCount: number;
  newlyAllowedCount: number;
  unchangedCount: number;
  wouldBlockSpendSavedCents: number;
  samplesTruncated: boolean;
  candidateDecisionCounts: {
    ALLOWED: number;
    PENDING_APPROVAL: number;
    BLOCKED_POLICY: number;
    BLOCKED_BUDGET: number;
    BLOCKED_LOOP: number;
  };
  changedSamples: PolicyReplayChangedSample[];
}

interface AgentReplayState {
  simulatedActionTimestamps: Date[];
  policyRequestTimestamps: Date[];
  simulatedSpendEntries: Array<{ createdAt: Date; amountCents: number }>;
}

/**
 * Deterministically replays historical ActionLog records in chronological order
 * against a candidate PolicyRule using each agent's simulated rolling windows.
 */
export function replayPolicyAgainstLogs(params: {
  candidateRule: ReplayCandidateRule;
  logs: ReplayableActionLog[];
}): PolicyReplayReport {
  const orderedLogs = [...params.logs].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
  );

  const syntheticRule: PolicyRuleData = {
    id: "replay-candidate",
    name: "replay-candidate",
    maxRefundCents: params.candidateRule.maxRefundCents,
    hardBlockRefundCents:
      params.candidateRule.hardBlockRefundCents ??
      params.candidateRule.maxRefundCents,
    maxActionsPerMinute: params.candidateRule.maxActionsPerMinute,
    maxRollingSpendCents: params.candidateRule.maxRollingSpendCents,
    rollingWindowMinutes: params.candidateRule.rollingWindowMinutes,
    enforcementMode: "ENFORCE",
    globalKillSwitch: false,
    active: true,
  };

  const agentStates = new Map<string, AgentReplayState>();
  const rollingWindowMs = params.candidateRule.rollingWindowMinutes * 60_000;

  let policyEvaluatedCount = 0;
  let skippedNonPolicyCount = 0;
  let newlyBlockedCount = 0;
  let newlyAllowedCount = 0;
  let unchangedCount = 0;
  let wouldBlockSpendSavedCents = 0;

  const candidateDecisionCounts = {
    ALLOWED: 0,
    PENDING_APPROVAL: 0,
    BLOCKED_POLICY: 0,
    BLOCKED_BUDGET: 0,
    BLOCKED_LOOP: 0,
  };
  const changedSamples: PolicyReplayChangedSample[] = [];

  for (const log of orderedLogs) {
    let state = agentStates.get(log.agentId);
    if (!state) {
      state = {
        simulatedActionTimestamps: [],
        policyRequestTimestamps: [],
        simulatedSpendEntries: [],
      };
      agentStates.set(log.agentId, state);
    }

    const nowMs = log.createdAt.getTime();
    const rateWindowStartMs = nowMs - RATE_LIMIT_WINDOW_MS;
    const budgetWindowStartMs = nowMs - rollingWindowMs;

    state.simulatedActionTimestamps = state.simulatedActionTimestamps.filter(
      (ts) => ts.getTime() >= rateWindowStartMs
    );
    state.policyRequestTimestamps = state.policyRequestTimestamps.filter(
      (ts) => ts.getTime() >= rateWindowStartMs
    );
    state.simulatedSpendEntries = state.simulatedSpendEntries.filter(
      (entry) => entry.createdAt.getTime() >= budgetWindowStartMs
    );

    const amountCents = log.amountCents;
    if (
      !POLICY_EVALUABLE_DECISIONS.has(log.decision) ||
      amountCents === null ||
      !Number.isInteger(amountCents) ||
      amountCents <= 0
    ) {
      // Preserve total 60s burst window and rate/spend effects for skipped events
      state.policyRequestTimestamps.push(log.createdAt);
      if (RATE_CONSUMING_NON_POLICY_DECISIONS.has(log.decision)) {
        state.simulatedActionTimestamps.push(log.createdAt);
        if (
          log.decision === "APPROVED_EXECUTED" &&
          amountCents !== null &&
          Number.isInteger(amountCents) &&
          amountCents > 0
        ) {
          state.simulatedSpendEntries.push({
            createdAt: log.createdAt,
            amountCents,
          });
        }
      }
      skippedNonPolicyCount += 1;
      continue;
    }

    policyEvaluatedCount += 1;

    const recentAllowedSpendCents = state.simulatedSpendEntries.reduce(
      (sum, entry) => sum + entry.amountCents,
      0
    );

    const simResult = evaluateRefundPolicy({
      agentId: log.agentId,
      agentKilled: false,
      amountCents,
      rule: syntheticRule,
      recentActionTimestamps: state.simulatedActionTimestamps,
      totalRequestsInWindow: state.policyRequestTimestamps.length,
      recentAllowedSpendCents,
      now: log.createdAt,
    });

    state.policyRequestTimestamps.push(log.createdAt);
    if (simResult.allowed) {
      state.simulatedActionTimestamps.push(log.createdAt);
      state.simulatedSpendEntries.push({
        createdAt: log.createdAt,
        amountCents,
      });
    }

    if (
      simResult.decision === "ALLOWED" ||
      simResult.decision === "PENDING_APPROVAL" ||
      simResult.decision === "BLOCKED_POLICY" ||
      simResult.decision === "BLOCKED_BUDGET" ||
      simResult.decision === "BLOCKED_LOOP"
    ) {
      candidateDecisionCounts[simResult.decision] += 1;
    }

    const actuallyExecuted = ACTUALLY_EXECUTED_DECISIONS.has(log.decision);
    if (actuallyExecuted && !simResult.allowed) {
      newlyBlockedCount += 1;
      wouldBlockSpendSavedCents += amountCents;
      if (changedSamples.length < MAX_CHANGED_SAMPLES) {
        changedSamples.push({
          logId: log.id,
          createdAt: log.createdAt.toISOString(),
          agentId: log.agentId,
          amountCents,
          actualDecision: log.decision,
          simulatedDecision: simResult.decision,
          simulatedReason: simResult.internalReason,
          changeType: "NEWLY_BLOCKED",
        });
      }
    } else if (!actuallyExecuted && simResult.allowed) {
      newlyAllowedCount += 1;
      if (changedSamples.length < MAX_CHANGED_SAMPLES) {
        changedSamples.push({
          logId: log.id,
          createdAt: log.createdAt.toISOString(),
          agentId: log.agentId,
          amountCents,
          actualDecision: log.decision,
          simulatedDecision: simResult.decision,
          simulatedReason: simResult.internalReason,
          changeType: "NEWLY_ALLOWED",
        });
      }
    } else {
      unchangedCount += 1;
    }
  }

  return {
    totalLogsScanned: orderedLogs.length,
    policyEvaluatedCount,
    skippedNonPolicyCount,
    newlyBlockedCount,
    newlyAllowedCount,
    unchangedCount,
    wouldBlockSpendSavedCents,
    samplesTruncated:
      newlyBlockedCount + newlyAllowedCount > changedSamples.length,
    candidateDecisionCounts,
    changedSamples,
  };
}
