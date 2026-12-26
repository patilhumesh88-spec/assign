"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { PolicyRuleDTO } from "./types";

interface PolicyConfigBarProps {
  rule: PolicyRuleDTO | null;
  replayingPolicy: boolean;
  onSavePolicy: (input: {
    maxRefundCents: number;
    hardBlockRefundCents: number;
    maxActionsPerMinute: number;
    maxRollingSpendCents: number;
    rollingWindowMinutes: number;
    enforcementMode: "ENFORCE" | "SHADOW";
  }) => Promise<{ ok: boolean; error?: string }>;
  onReplayPolicy: (input: {
    maxRefundCents: number;
    hardBlockRefundCents: number;
    maxActionsPerMinute: number;
    maxRollingSpendCents: number;
    rollingWindowMinutes: number;
  }) => Promise<void>;
  onToggleKillSwitch: (enabled: boolean) => Promise<{
    ok: boolean;
    error?: string;
  }>;
}

interface PolicyRulesFormProps {
  rule: PolicyRuleDTO | null;
  replayingPolicy: boolean;
  onSavePolicy: PolicyConfigBarProps["onSavePolicy"];
  onReplayPolicy: PolicyConfigBarProps["onReplayPolicy"];
  onFeedback: (message: string | null) => void;
}

function PolicyRulesForm({
  rule,
  replayingPolicy,
  onSavePolicy,
  onReplayPolicy,
  onFeedback,
}: PolicyRulesFormProps) {
  const [capDollars, setCapDollars] = useState<string>(
    rule ? (rule.maxRefundCents / 100).toFixed(2) : "150.00"
  );
  const [hardBlockDollars, setHardBlockDollars] = useState<string>(
    rule
      ? ((rule.hardBlockRefundCents ?? rule.maxRefundCents) / 100).toFixed(2)
      : "300.00"
  );
  const [rateLimit, setRateLimit] = useState<string>(
    rule ? String(rule.maxActionsPerMinute) : "5"
  );
  const [rollingDollars, setRollingDollars] = useState<string>(
    rule ? (rule.maxRollingSpendCents / 100).toFixed(2) : "300.00"
  );
  const [rollingMinutes, setRollingMinutes] = useState<string>(
    rule ? String(rule.rollingWindowMinutes) : "60"
  );
  const [enforcementMode, setEnforcementMode] = useState<"ENFORCE" | "SHADOW">(
    rule?.enforcementMode === "SHADOW" ? "SHADOW" : "ENFORCE"
  );
  const [savingRule, setSavingRule] = useState(false);

  function parseCandidateInputs() {
    const parsedCap = Number(capDollars);
    const parsedHardBlock = Number(hardBlockDollars);
    const parsedRate = Number(rateLimit);
    const parsedRolling = Number(rollingDollars);
    const parsedWindow = Number(rollingMinutes);

    if (!Number.isFinite(parsedCap) || parsedCap < 0) {
      onFeedback("Invalid auto-approve cap.");
      return null;
    }
    if (!Number.isFinite(parsedHardBlock) || parsedHardBlock < parsedCap) {
      onFeedback("Hard block cap must be >= auto-approve cap.");
      return null;
    }
    if (!Number.isInteger(parsedRate) || parsedRate < 1) {
      onFeedback("Rate limit must be an integer >= 1.");
      return null;
    }
    if (!Number.isFinite(parsedRolling) || parsedRolling < 0) {
      onFeedback("Invalid rolling spend budget.");
      return null;
    }
    if (!Number.isInteger(parsedWindow) || parsedWindow < 1) {
      onFeedback("Rolling window must be >= 1 min.");
      return null;
    }

    return {
      maxRefundCents: Math.round(parsedCap * 100),
      hardBlockRefundCents: Math.round(parsedHardBlock * 100),
      maxActionsPerMinute: parsedRate,
      maxRollingSpendCents: Math.round(parsedRolling * 100),
      rollingWindowMinutes: parsedWindow,
    };
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onFeedback(null);

    const candidate = parseCandidateInputs();
    if (!candidate) return;

    setSavingRule(true);
    try {
      const res = await onSavePolicy({
        ...candidate,
        enforcementMode,
      });
      onFeedback(
        res.ok ? "Saved" : (res.error ?? "Failed to update policy.")
      );
    } finally {
      setSavingRule(false);
    }
  }

  async function handleReplayClick() {
    onFeedback(null);
    const candidate = parseCandidateInputs();
    if (!candidate) return;
    await onReplayPolicy(candidate);
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-wrap items-end gap-2.5">
      <label className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
          Cap ($)
        </span>
        <input
          type="number"
          min={0}
          step="0.01"
          aria-label="Max Refund Cap ($)"
          value={capDollars}
          onChange={(e) => setCapDollars(e.target.value)}
          className="w-24 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
          Hard Block ($)
        </span>
        <input
          type="number"
          min={0}
          step="0.01"
          aria-label="Hard Block Cap ($)"
          value={hardBlockDollars}
          onChange={(e) => setHardBlockDollars(e.target.value)}
          className="w-24 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
          Calls / 60s
        </span>
        <input
          type="number"
          min={1}
          step="1"
          aria-label="Rate Limit (calls / 60s)"
          value={rateLimit}
          onChange={(e) => setRateLimit(e.target.value)}
          className="w-20 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
          Rolling ($)
        </span>
        <input
          type="number"
          min={0}
          step="0.01"
          aria-label="Rolling Spend Budget ($)"
          value={rollingDollars}
          onChange={(e) => setRollingDollars(e.target.value)}
          className="w-24 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
          Window (m)
        </span>
        <input
          type="number"
          min={1}
          step="1"
          aria-label="Rolling Window (minutes)"
          value={rollingMinutes}
          onChange={(e) => setRollingMinutes(e.target.value)}
          className="w-20 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
          Mode
        </span>
        <select
          aria-label="Enforcement Mode"
          value={enforcementMode}
          onChange={(e) =>
            setEnforcementMode(
              e.target.value === "SHADOW" ? "SHADOW" : "ENFORCE"
            )
          }
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
        >
          <option value="ENFORCE">Enforce</option>
          <option value="SHADOW">Shadow</option>
        </select>
      </label>

      <button
        type="button"
        onClick={() => void handleReplayClick()}
        disabled={replayingPolicy || savingRule}
        className="rounded-md border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-900 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {replayingPolicy ? "Replaying..." : "Replay Candidate Rules"}
      </button>

      <button
        type="submit"
        disabled={savingRule || replayingPolicy}
        className="rounded-md bg-slate-950 px-3.5 py-1.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {savingRule ? "Saving..." : "Save Rules"}
      </button>
    </form>
  );
}

export function PolicyConfigBar({
  rule,
  replayingPolicy,
  onSavePolicy,
  onReplayPolicy,
  onToggleKillSwitch,
}: PolicyConfigBarProps) {
  const router = useRouter();
  const [togglingKill, setTogglingKill] = useState(false);
  const [locking, setLocking] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isKilled = rule?.globalKillSwitch ?? false;
  const isShadow = rule?.enforcementMode === "SHADOW";
  const formSyncKey = rule
    ? `${rule.id}:${rule.updatedAt ?? ""}:${rule.maxRefundCents}:${rule.hardBlockRefundCents ?? rule.maxRefundCents}:${rule.maxActionsPerMinute}:${rule.maxRollingSpendCents}:${rule.rollingWindowMinutes}:${rule.enforcementMode ?? "ENFORCE"}`
    : "empty";

  async function handleKillToggle() {
    setTogglingKill(true);
    setFeedback(null);
    try {
      const res = await onToggleKillSwitch(!isKilled);
      if (!res.ok) {
        setFeedback(res.error ?? "Failed to toggle kill switch.");
      }
    } finally {
      setTogglingKill(false);
    }
  }

  async function handleLock() {
    setLocking(true);
    try {
      await fetch("/api/admin/session", { method: "DELETE" });
      router.refresh();
    } finally {
      setLocking(false);
    }
  }

  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-900 bg-slate-950 text-sm font-bold text-white">
            RG
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold tracking-tight text-slate-950">
                RewindGuard
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  isKilled
                    ? "border-rose-300 bg-rose-50 text-rose-800"
                    : "border-emerald-300 bg-emerald-50 text-emerald-800"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isKilled ? "bg-rose-600" : "bg-emerald-600"
                  }`}
                />
                {isKilled
                  ? "KILL SWITCH ACTIVE"
                  : rule?.active
                    ? "FIREWALL ACTIVE"
                    : "INACTIVE"}
              </span>
              {isShadow && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-950">
                  SHADOW MODE (OBSERVE ONLY)
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Secretless AI-agent execution firewall · cumulative budgets &
              ownership gates
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <PolicyRulesForm
            key={formSyncKey}
            rule={rule}
            replayingPolicy={replayingPolicy}
            onSavePolicy={onSavePolicy}
            onReplayPolicy={onReplayPolicy}
            onFeedback={setFeedback}
          />

          <button
            type="button"
            onClick={handleKillToggle}
            disabled={togglingKill}
            className={`rounded-md border px-3.5 py-1.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
              isKilled
                ? "border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800"
                : "border-rose-700 bg-rose-50 text-rose-800 hover:bg-rose-700 hover:text-white"
            }`}
          >
            {togglingKill
              ? "Updating..."
              : isKilled
                ? "Disable Kill Switch"
                : "Global Kill Switch"}
          </button>

          <button
            type="button"
            onClick={handleLock}
            disabled={locking}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-900 hover:text-slate-950 disabled:opacity-50"
          >
            {locking ? "..." : "Lock"}
          </button>

          {feedback && (
            <span className="text-xs font-medium text-slate-600">
              {feedback}
            </span>
          )}
        </div>
      </div>
    </header>
  );
}
