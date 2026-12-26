"use client";

import { formatTime, type MockFeatureFlagDTO } from "./types";

interface FeatureFlagsTableProps {
  flags: MockFeatureFlagDTO[];
  onRefresh: () => Promise<void>;
}

export function FeatureFlagsTable({
  flags,
  onRefresh,
}: FeatureFlagsTableProps) {
  const enabledCount = flags.filter((f) => f.enabled).length;

  return (
    <div>
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
        <p className="text-xs text-slate-500">
          {enabledCount} ENABLED · {flags.length - enabledCount} DISABLED (HTTP{" "}
          <span className="font-mono text-slate-700">REVERSIBLE</span> target)
        </p>
        <button
          type="button"
          onClick={onRefresh}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-slate-900 hover:text-slate-950"
        >
          Refresh
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="px-4 py-2.5">Flag Key / Description</th>
              <th className="px-4 py-2.5 text-right">Rollout</th>
              <th className="px-4 py-2.5">State</th>
              <th className="px-4 py-2.5 text-right">Updated</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {flags.map((flag) => (
              <tr key={flag.key} className="hover:bg-slate-50/70">
                <td className="px-4 py-2.5">
                  <div className="font-mono text-[11px] font-semibold text-slate-900">
                    {flag.key}
                  </div>
                  <div className="text-slate-500">{flag.description}</div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                  {flag.rolloutPercent}%
                </td>
                <td className="whitespace-nowrap px-4 py-2.5">
                  <span
                    className={`inline-flex rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                      flag.enabled
                        ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                        : "border-slate-300 bg-slate-100 text-slate-700"
                    }`}
                  >
                    {flag.enabled ? "ENABLED" : "DISABLED"}
                  </span>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">
                  {formatTime(flag.updatedAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
