"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

interface AdminLoginGateProps {
  allowDevQuickUnlock?: boolean;
}

export function AdminLoginGate({
  allowDevQuickUnlock = false,
}: AdminLoginGateProps) {
  const router = useRouter();
  const [secret, setSecret] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submitSessionRequest(payload: Record<string, unknown>) {
    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as {
        authenticated?: boolean;
        error?: string;
      };
      if (!res.ok || !body.authenticated) {
        setError(body.error ?? "Authentication failed.");
        return;
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error unlocking.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!secret.trim()) {
      setError("Enter the admin secret to unlock the firewall console.");
      return;
    }

    await submitSessionRequest({ secret: secret.trim() });
  }

  async function handleDevQuickUnlock() {
    setError(null);
    await submitSessionRequest({ devQuickUnlock: true });
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 text-slate-950">
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-md border border-slate-900 bg-slate-950 text-sm font-bold text-white">
            RG
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-950">
              RewindGuard Admin Unlock
            </h1>
            <p className="text-xs text-slate-500">
              Secretless AI-agent execution firewall console
            </p>
          </div>
        </div>

        <form onSubmit={handleUnlock} className="mt-6 flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-600">
              Admin Secret
            </span>
            <input
              type="password"
              aria-label="Admin Secret"
              placeholder="Enter ADMIN_API_SECRET"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-950 focus:border-slate-900 focus:outline-none"
            />
          </label>

          {error && (
            <p
              role="alert"
              className="rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-950 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? "Unlocking..." : "Unlock Console"}
          </button>

          {allowDevQuickUnlock && (
            <div className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <span>Local dev mode active</span>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleDevQuickUnlock()}
                className="font-mono font-semibold text-slate-900 underline underline-offset-2 hover:text-slate-700 disabled:opacity-50"
              >
                Use Local Dev Secret
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
