import { z } from "zod";
import {
  FeatureFlagSnapshotSchema,
  type FeatureFlagSnapshot,
} from "@/lib/snapshot/schemas";
import { resolveHttpServiceBaseUrl } from "./stripe-http";
import { ConnectorUpstreamError, type ConnectorAdapter } from "./types";

const DEV_FALLBACK_FLAGS_SECRET = "rg_upstream_flags_dev_secret";

export interface FeatureFlagMutationInput {
  key: string;
  enabled: boolean;
  rolloutPercent: number;
}

const UpstreamFlagEnvelopeSchema = z.object({
  flag: FeatureFlagSnapshotSchema,
});

function getUpstreamFlagsSecret(): string | null {
  const configured = process.env.UPSTREAM_FLAGS_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV !== "production") return DEV_FALLBACK_FLAGS_SECRET;
  return null;
}

function getFlagsHttpConfig() {
  const secret = getUpstreamFlagsSecret();
  if (!secret) {
    throw new ConnectorUpstreamError(
      500,
      null,
      false,
      "Server configuration error: UPSTREAM_FLAGS_SECRET missing."
    );
  }
  const baseUrl = resolveHttpServiceBaseUrl("UPSTREAM_FLAGS_BASE_URL");
  if (!baseUrl) {
    throw new ConnectorUpstreamError(
      500,
      null,
      false,
      "Server configuration error: valid UPSTREAM_FLAGS_BASE_URL is required."
    );
  }
  return { baseUrl, secret };
}

async function requestFlagHttp(
  method: "GET" | "PUT",
  key: string,
  body?: { enabled: boolean; rolloutPercent: number }
): Promise<FeatureFlagSnapshot> {
  const { baseUrl, secret } = getFlagsHttpConfig();
  const url = `${baseUrl}/api/mock-flags/${encodeURIComponent(key)}`;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${secret}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    throw new ConnectorUpstreamError(
      isTimeout ? 504 : 502,
      null,
      isTimeout,
      isTimeout
        ? "Upstream feature flag service timed out after 5000ms."
        : error instanceof Error
          ? `Upstream feature flag service failed: ${error.message}`
          : "Upstream feature flag service failed."
    );
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  const errorMessage =
    data &&
    typeof data === "object" &&
    "error" in data &&
    typeof (data as { error: unknown }).error === "string"
      ? (data as { error: string }).error
      : null;

  if (!res.ok) {
    const isTargetRejected =
      res.status === 400 || res.status === 404 || res.status === 409;
    throw new ConnectorUpstreamError(
      isTargetRejected ? res.status : 502,
      res.status,
      false,
      errorMessage ?? `Upstream feature flag HTTP ${res.status}.`
    );
  }

  const parsed = UpstreamFlagEnvelopeSchema.safeParse(data);
  if (!parsed.success) {
    throw new ConnectorUpstreamError(
      502,
      res.status,
      false,
      "Upstream feature flag service returned an invalid payload."
    );
  }

  return parsed.data.flag;
}

export const featureFlagAdapter: ConnectorAdapter<
  FeatureFlagMutationInput,
  FeatureFlagSnapshot
> = {
  name: "feature-flags",
  reversibility: "REVERSIBLE",

  async fetchBefore(input) {
    return requestFlagHttp("GET", input.key);
  },

  async execute(input) {
    return requestFlagHttp("PUT", input.key, {
      enabled: input.enabled,
      rolloutPercent: input.rolloutPercent,
    });
  },

  async fetchAfter(_input, executedState) {
    return executedState;
  },

  async compensate(input, beforeState) {
    return requestFlagHttp("PUT", input.key, {
      enabled: beforeState.enabled,
      rolloutPercent: beforeState.rolloutPercent,
    });
  },
};
