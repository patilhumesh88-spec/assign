"use client";

import { useState } from "react";
import {
  rollbackActionLogAction,
  rollbackAgentActionsAction,
  toggleKillSwitchAction,
  updatePolicyAction,
} from "@/app/actions";
import { AuditLogTable } from "./AuditLogTable";
import { PolicyConfigBar } from "./PolicyConfigBar";
import { RogueSimulator } from "./RogueSimulator";
import { TransactionsTable } from "./TransactionsTable";
import {
  getErrorMessage,
  type ActionLogDTO,
  type ControlPlaneAuditDTO,
  type MockTransactionDTO,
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
}

export function DashboardClient({
  initialRule,
  initialTransactions,
  initialLogs,
  initialNextCursor,
  initialTotalCount,
  initialControlEvents,
}: DashboardClientProps) {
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

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [simBanner, setSimBanner] = useState<SimBanner | null>(null);

  async function refreshDashboardData() {
    try {
      const [policyRes, txnRes, logsRes] = await Promise.all([
        fetch("/api/policy", { cache: "no-store" }),
        fetch("/api/transactions", { cache: "no-store" }),
        fetch("/api/logs?limit=50", { cache: "no-store" }),
      ]);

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

      setTransactions(txnData.transactions);
      setLogs(logsData.logs);
      setNextCursor(logsData.nextCursor);
      setTotalCount(logsData.totalCount);
      setControlEvents(logsData.controlEvents);
    } catch (error) {
      setSimBanner({
        tone: "rose",
        message: getErrorMessage(
          error,
          "Network error while refreshing dashboard."
        ),
      });
    }
  }

  async function handleLoadMoreLogs() {
    if (!nextCursor) return;
    try {
      const res = await fetch(
        `/api/logs?limit=50&cursor=${encodeURIComponent(nextCursor)}`,
        { cache: "no-store" }
      );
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
    maxActionsPerMinute: number;
    maxRollingSpendCents: number;
    rollingWindowMinutes: number;
  }) {
    const res = await updatePolicyAction(input);
    if (res.ok) {
      setRule(res.rule);
      await refreshDashboardData();
      setSimBanner({
        tone: "slate",
        message: "Policy rules updated and logged to Control Plane Audit.",
      });
    }
    return { ok: res.ok, error: res.ok ? undefined : res.error };
  }

  async function handleToggleKillSwitch(enabled: boolean) {
    const res = await toggleKillSwitchAction({ scope: "GLOBAL", enabled });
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

  async function handleRollbackSingle(actionLogId: string) {
    setBusyAction(`rb:${actionLogId}`);
    try {
      const res = await rollbackActionLogAction(actionLogId);
      await refreshDashboardData();
      if (!res.ok) {
        setSimBanner({ tone: "rose", message: res.error });
        return;
      }
      const summary = res.restoredTransactions
        .map((t) => `${t.id} (${t.status})`)
        .join(", ");
      setSimBanner({
        tone: "emerald",
        message: `Rolled back ${actionLogId} — restored ${summary || "record"}.`,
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
        onSavePolicy={handleSavePolicy}
        onToggleKillSwitch={handleToggleKillSwitch}
      />

      <main className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
        <RogueSimulator
          rule={rule}
          transactions={transactions}
          busyAction={busyAction}
          setBusyAction={setBusyAction}
          simBanner={simBanner}
          setSimBanner={setSimBanner}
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
            onRefresh={refreshDashboardData}
          />
        </div>
      </main>
    </div>
  );
}
