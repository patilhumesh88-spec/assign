export interface PolicyRuleDTO {
  id: string;
  name: string;
  maxRefundCents: number;
  hardBlockRefundCents?: number;
  maxActionsPerMinute: number;
  maxRollingSpendCents: number;
  rollingWindowMinutes: number;
  enforcementMode?: string;
  globalKillSwitch: boolean;
  active: boolean;
  updatedAt?: string;
}

export interface ApprovalRequestDTO {
  id: string;
  actionLogId: string;
  agentId: string;
  transactionId: string;
  amountCents: number;
  customerEmail: string;
  currency: string;
  status: string;
  reviewer: string | null;
  reviewNote: string | null;
  executionActionLogId: string | null;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface MockFeatureFlagDTO {
  key: string;
  enabled: boolean;
  rolloutPercent: number;
  description: string;
  updatedAt: string;
}

export interface MockRefundDTO {
  id: string;
  transactionId: string;
  amountCents: number;
  idempotencyKey: string;
  createdAt: string;
}

export interface MockTransactionDTO {
  id: string;
  customerEmail: string;
  amountCents: number;
  currency: string;
  refundedCents: number;
  status: string;
  updatedAt: string;
  refunds?: MockRefundDTO[];
}

export interface StateSnapshotDTO {
  id: string;
  actionLogId: string;
  targetTable: string;
  targetRecordId: string;
  beforeStateJson: string;
  afterStateJson: string | null;
}

export interface ActionLogDTO {
  id: string;
  agentId: string;
  endpoint: string;
  payloadJson: string;
  amountCents: number | null;
  decision: string;
  reason: string;
  enforcementMode?: string;
  shadowWouldBlockDecision?: string | null;
  reversibility: string;
  idempotencyKey: string | null;
  clientIdempotencyKey: string | null;
  httpStatus: number;
  upstreamStatus: number | null;
  upstreamRefundId: string | null;
  rolledBack: boolean;
  createdAt: string;
  snapshots: StateSnapshotDTO[];
}

export interface ControlPlaneAuditDTO {
  id: string;
  actor: string;
  eventType: string;
  detailsJson: string;
  createdAt: string;
}

export interface PolicyReplayChangedSampleDTO {
  logId: string;
  createdAt: string;
  agentId: string;
  amountCents: number;
  actualDecision: string;
  simulatedDecision: string;
  simulatedReason: string;
  changeType: "NEWLY_BLOCKED" | "NEWLY_ALLOWED";
}

export interface PolicyReplayReportDTO {
  lookbackHours: number;
  agentId: string | null;
  truncated?: boolean;
  samplesTruncated?: boolean;
  totalLogsScanned: number;
  policyEvaluatedCount: number;
  skippedNonPolicyCount: number;
  newlyBlockedCount: number;
  newlyAllowedCount: number;
  unchangedCount: number;
  wouldBlockSpendSavedCents: number;
  candidateDecisionCounts: {
    ALLOWED: number;
    PENDING_APPROVAL?: number;
    BLOCKED_POLICY: number;
    BLOCKED_BUDGET: number;
    BLOCKED_LOOP: number;
  };
  changedSamples: PolicyReplayChangedSampleDTO[];
}

export interface SimBanner {
  tone: "emerald" | "rose" | "amber" | "slate";
  message: string;
}

export type DevAgentId =
  | "support-agent-01"
  | "rogue-agent-01"
  | "rogue-loop-01";

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function getRemainingCents(txn: MockTransactionDTO): number {
  return Math.max(0, txn.amountCents - txn.refundedCents);
}

export function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
