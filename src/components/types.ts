export interface PolicyRuleDTO {
  id: string;
  name: string;
  maxRefundCents: number;
  maxActionsPerMinute: number;
  maxRollingSpendCents: number;
  rollingWindowMinutes: number;
  globalKillSwitch: boolean;
  active: boolean;
  updatedAt?: string;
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
