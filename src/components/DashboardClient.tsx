"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  decideApprovalAction,
  replayPolicyAction,
  rollbackActionLogAction,
  rollbackAgentActionsAction,
  toggleKillSwitchAction,
  updatePolicyAction,
} from "@/app/actions";
import { ApprovalQueuePanel } from "./ApprovalQueuePanel";
import { AuditLogTable } from "./AuditLogTable";
import { PolicyConfigBar } from "./PolicyConfigBar";
import { PolicyReplayPanel } from "./PolicyReplayPanel";
import { RogueSimulator } from "./RogueSimulator";
import { TransactionsTable } from "./TransactionsTable";
import {
  getErrorMessage,
  type ActionLogDTO,
  type ApprovalRequestDTO,
  type ControlPlaneAuditDTO,
  type MockFeatureFlagDTO,
  type MockTransactionDTO,
  type PolicyReplayReportDTO,
  type PolicyRuleDTO,
  type SimBanner,
} from "./types";

interface DashboardClientProps {
  initialRule: PolicyRuleDTO | null;
  initialTransactions: MockTransactionDTO[];
  initialLogs: ActionLogDTO[];
  initialNextCursor: string | null;
  initialTotalCount: number;
  initialControlEvents: ControlPlaneAuditDTO[];
  initialApprovals: ApprovalRequestDTO[];
  initialFlags: MockFeatureFlagDTO[];
}

interface ReplayCandidateInput {
  maxRefundCents: number;
  hardBlockRefundCents: number;
  maxActionsPerMinute: number;
  maxRollingSpendCents: number;
  rollingWindowMinutes: number;
}

export function DashboardClient({
  initialRule,
  initialTransactions,
  initialLogs,
  initialNextCursor,
  initialTotalCount,
  initialControlEvents,
  initialApprovals,
  initialFlags,
}: DashboardClientProps) {
  const router = useRouter();
  const [rule, setRule] = useState<PolicyRuleDTO | null>(initialRule);
  const [transactions, setTransactions] =
    useState<MockTransactionDTO[]>(initialTransactions);
  const [logs, setLogs] = useState<ActionLogDTO[]>(initialLogs);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialNextCursor
  );
  const [totalCount, setTotalCount] = useState<number>(initialTotalCount);
  const [controlEvents, setControlEvents] =
    useState<ControlPlaneAuditDTO[]>(initialControlEvents);
  const [approvals, setApprovals] =
    useState<ApprovalRequestDTO[]>(initialApprovals);
  const [flags, setFlags] = useState<MockFeatureFlagDTO[]>(initialFlags);

  const [rightTab, setRightTab] = useState<"transactions" | "flags">(
    "transactions"
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [simBanner, setSimBanner] = useState<SimBanner | null>(null);
  const [replayReport, setReplayReport] =
    useState<PolicyReplayReportDTO | null>(null);
  const [lastReplayCandidate, setLastReplayCandidate] =
    useState<ReplayCandidateInput | null>(null);
  const [replayingPolicy, setReplayingPolicy] = useState(false);

  async function refreshDashboardData(): Promise<ActionLogDTO[] | null> {
    try {
      const [policyRes, txnRes, logsRes, approvalsRes, flagsRes] =
        await Promise.all([
          fetch("/api/policy", { cache: "no-store" }),
          fetch("/api/transactions", { cache: "no-store" }),
          fetch("/api/logs?limit=50", { cache: "no-store" }),
          fetch("/api/approvals", { cache: "no-store" }),
          fetch("/api/flags", { cache: "no-store" }),
        ]);

      if (
        policyRes.status === 401 ||
        txnRes.status === 401 ||
        logsRes.status === 401 ||
        approvalsRes.status === 401 ||
        flagsRes.status === 401
      ) {
        router.refresh();
        return null;
      }

      if (!txnRes.ok || !logsRes.ok) {
        throw new Error("Failed to refresh transactions or audit logs.");
      }

      if (policyRes.ok) {
        const data = (await policyRes.json()) as { rule: PolicyRuleDTO };
        setRule(data.rule);
      }

      const [txnData, logsData] = await Promise.all([
        txnRes.json() as Promise<{ transactions: MockTransactionDTO[] }>,
        logsRes.json() as Promise<{
          logs: ActionLogDTO[];
          nextCursor: string | null;
          totalCount: number;
          controlEvents: ControlPlaneAuditDTO[];
        }>,
      ]);

      if (approvalsRes.ok) {
        const aprData = (await approvalsRes.json()) as {
          approvals: ApprovalRequestDTO[];
        };
        setApprovals(aprData.approvals);
      }

      if (flagsRes.ok) {
        const flagsData = (await flagsRes.json()) as {
          flags: MockFeatureFlagDTO[];
        };
        setFlags(flagsData.flags);
      }

      setTransactions(txnData.transactions);
      setLogs(logsData.logs);
      setNextCursor(logsData.nextCursor);
      setTotalCount(logsData.totalCount);
      setControlEvents(logsData.controlEvents);
      return logsData.logs;
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error while refreshing dashboard."
        ),
      });
      return null;
    }
  }

  async function handleRefreshVoid() {
    await refreshDashboardData();
  }

  async function handleLoadMoreLogs() {
    if (!nextCursor) return;
    try {
      const res = await fetch(
        `/api/logs?limit=50&cursor=${encodeURIComponent(nextCursor)}`,
        { cache: "no-store" }
      );
      if (res.status === 401) {
        router.refresh();
        return;
      }
      if (!res.ok) throw new Error("Failed to load older logs.");
      const data = (await res.json()) as {
        logs: ActionLogDTO[];
        nextCursor: string | null;
        totalCount: number;
      };
      setLogs((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const incoming = data.logs.filter((item) => !seen.has(item.id));
        return [...prev, ...incoming];
      });
      setNextCursor(data.nextCursor);
      setTotalCount(data.totalCount);
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(error, "Failed to load more logs."),
      });
    }
  }

  async function handleSavePolicy(input: {
    maxRefundCents: number;
    hardBlockRefundCents: number;
    maxActionsPerMinute: number;
    maxRollingSpendCents: number;
    rollingWindowMinutes: number;
    enforcementMode: "ENFORCE" | "SHADOW";
  }) {
    const res = await updatePolicyAction(input);
    if (!res.ok && res.error === "Unauthorized") {
      router.refresh();
      return { ok: false, error: res.error };
    }
    if (res.ok) {
      setRule(res.rule);
      await refreshDashboardData();
      setSimBanner({
        tone: input.enforcementMode === "SHADOW" ? "amber" : "slate",
        message: `Policy rules updated (${input.enforcementMode} mode) and logged to Control Plane Audit.`,
      });
    }
    return { ok: res.ok, error: res.ok ? undefined : res.error };
  }

  async function runReplay(
    candidate: ReplayCandidateInput,
    lookbackHours: 1 | 24 | 168
  ) {
    setReplayingPolicy(true);
    setLastReplayCandidate(candidate);
    try {
      const res = await replayPolicyAction({
        ...candidate,
        lookbackHours,
      });
      if (!res.ok) {
        if (res.error === "Unauthorized") {
          router.refresh();
          return;
        }
        setSimBanner({ tone: "rose", message: res.error });
        return;
      }
      setReplayReport(res.report);
      setSimBanner({
        tone: "slate",
        message: `Historical replay (${lookbackHours}h) complete: ${res.report.newlyBlockedCount} newly blocked, ${res.report.newlyAllowedCount} newly allowed across ${res.report.policyEvaluatedCount} evaluated action(s).`,
      });
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Failed to run historical policy replay."
        ),
      });
    } finally {
      setReplayingPolicy(false);
    }
  }

  async function handleReplayPolicy(candidate: ReplayCandidateInput) {
    await runReplay(candidate, 24);
  }

  async function handleChangeReplayLookback(lookbackHours: 1 | 24 | 168) {
    const candidate = lastReplayCandidate ?? {
      maxRefundCents: rule?.maxRefundCents ?? 15000,
      hardBlockRefundCents:
        rule?.hardBlockRefundCents ?? rule?.maxRefundCents ?? 30000,
      maxActionsPerMinute: rule?.maxActionsPerMinute ?? 5,
      maxRollingSpendCents: rule?.maxRollingSpendCents ?? 30000,
      rollingWindowMinutes: rule?.rollingWindowMinutes ?? 60,
    };
    await runReplay(candidate, lookbackHours);
  }

  async function handleToggleKillSwitch(enabled: boolean) {
    const res = await toggleKillSwitchAction({ scope: "GLOBAL", enabled });
    if (!res.ok && res.error === "Unauthorized") {
      router.refresh();
      return { ok: false, error: res.error };
    }
    if (res.ok) {
      await refreshDashboardData();
      setSimBanner({
        tone: enabled ? "rose" : "emerald",
        message: enabled
          ? "Global Kill Switch ENABLED — all agent execution halted."
          : "Global Kill Switch DISABLED — normal guardrail evaluation resumed.",
      });
    }
    return { ok: res.ok, error: res.ok ? undefined : res.error };
  }

  async function handleDecideApproval(input: {
    approvalId: string;
    action: "APPROVE" | "REJECT";
    reviewNote?: string;
  }) {
    setBusyAction(`apr:${input.approvalId}`);
    try {
      const res = await decideApprovalAction(input);
      if (!res.ok && res.error === "Unauthorized") {
        router.refresh();
        return;
      }
      await refreshDashboardData();
      if (!res.ok) {
        setSimBanner({ tone: "rose", message: res.error });
        return;
      }
      setSimBanner({
        tone: input.action === "APPROVE" ? "emerald" : "slate",
        message:
          input.action === "APPROVE"
            ? `Approval ${input.approvalId} APPROVED & executed (${res.approval.transactionId}) — logged as APPROVED_EXECUTED.`
            : `Approval ${input.approvalId} REJECTED (${res.approval.transactionId}).`,
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRollbackSingle(actionLogId: string) {
    setBusyAction(`rb:${actionLogId}`);
    try {
      const res = await rollbackActionLogAction(actionLogId);
      if (!res.ok && res.error === "Unauthorized") {
        router.refresh();
        return;
      }
      await refreshDashboardData();
      if (!res.ok) {
        setSimBanner({ tone: "rose", message: res.error });
        return;
      }
      const restoredItems = [
        ...res.restoredTransactions.map((t) => `${t.id} (${t.status})`),
        ...(res.restoredFlags ?? []).map(
          (f) => `${f.key} (enabled=${String(f.enabled)}, ${f.rolloutPercent}%)`
        ),
      ];
      setSimBanner({
        tone: "emerald",
        message: `Rolled back ${actionLogId} — restored ${restoredItems.join(", ") || "record"}.`,
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRollbackAll(agentId: string) {
    if (!agentId) return;
    setBusyAction("rb:batch");
    try {
      const res = await rollbackAgentActionsAction(agentId);
      if (!res.ok && res.error === "Unauthorized") {
        router.refresh();
        return;
      }
      await refreshDashboardData();
      if (!res.ok) {
        setSimBanner({ tone: "rose", message: res.error });
        return;
      }
      setSimBanner({
        tone: "emerald",
        message: `Rolled back ${res.rolledBackCount} action(s) for ${agentId}${res.failed.length > 0 ? ` (${res.failed.length} failed)` : ""}.`,
      });
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-950">
      <PolicyConfigBar
        rule={rule}
        replayingPolicy={replayingPolicy}
        onSavePolicy={handleSavePolicy}
        onReplayPolicy={handleReplayPolicy}
        onToggleKillSwitch={handleToggleKillSwitch}
      />

      <main className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
        {replayReport && (
          <PolicyReplayPanel
            report={replayReport}
            replaying={replayingPolicy}
            onChangeLookback={handleChangeReplayLookback}
            onClose={() => setReplayReport(null)}
          />
        )}

        <ApprovalQueuePanel
          approvals={approvals}
          busyAction={busyAction}
          onDecideApproval={handleDecideApproval}
        />

        <RogueSimulator
          rule={rule}
          transactions={transactions}
          flags={flags}
          busyAction={busyAction}
          setBusyAction={setBusyAction}
          simBanner={simBanner}
          setSimBanner={setSimBanner}
          onSwitchRightTab={setRightTab}
          onAfterSimulation={refreshDashboardData}
        />

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <AuditLogTable
            logs={logs}
            totalCount={totalCount}
            nextCursor={nextCursor}
            controlEvents={controlEvents}
            busyAction={busyAction}
            onLoadMore={handleLoadMoreLogs}
            onRollbackSingle={handleRollbackSingle}
            onRollbackAll={handleRollbackAll}
          />

          <TransactionsTable
            transactions={transactions}
            flags={flags}
            activeTab={rightTab}
            onTabChange={setRightTab}
            onRefresh={handleRefreshVoid}
          />
        </div>
      </main>
    </div>
  );
}
