import { z } from "zod";

const DEV_FALLBACK_UPSTREAM_SECRET = "rg_upstream_dev_secret";
const DEV_FALLBACK_UPSTREAM_BASE_URL = "http://127.0.0.1:3000";

export const UpstreamTransactionMetaSchema = z.object({
  transaction: z.object({
    id: z.string().min(1),
    customerEmail: z.string().email(),
    currency: z.string().min(1),
    amountCents: z.number().int(),
    refundedCents: z.number().int(),
    status: z.string(),
  }),
});

export type UpstreamTransactionMeta = z.infer<
  typeof UpstreamTransactionMetaSchema
>["transaction"];

export const UpstreamSuccessSchema = z.object({
  refund: z
    .object({
      id: z.string().min(1),
      transactionId: z.string().min(1),
      amountCents: z.number().int(),
      idempotencyKey: z.string().min(1),
    })
    .passthrough(),
  transaction: z.record(z.string(), z.unknown()),
  idempotentReplay: z.boolean().optional(),
});

export function getServerUpstreamSecret(): string | null {
  const configured = process.env.UPSTREAM_STRIPE_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV !== "production") return DEV_FALLBACK_UPSTREAM_SECRET;
  return null;
}

export function resolveHttpServiceBaseUrl(
  envVarName: "UPSTREAM_STRIPE_BASE_URL" | "UPSTREAM_FLAGS_BASE_URL"
): string | null {
  const configured = process.env[envVarName]?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (process.env.NODE_ENV !== "production") {
    return DEV_FALLBACK_UPSTREAM_BASE_URL;
  }
  return null;
}

export function resolveUpstreamBaseUrl(): string | null {
  return resolveHttpServiceBaseUrl("UPSTREAM_STRIPE_BASE_URL");
}

export type UpstreamMetaFetchResult =
  | { ok: true; transaction: UpstreamTransactionMeta; upstreamStatus: number }
  | {
      ok: false;
      decision: "TARGET_REJECTED" | "UPSTREAM_ERROR" | "UPSTREAM_TIMEOUT";
      httpStatus: number;
      upstreamStatus: number | null;
      internalReason: string;
      publicReason: string;
    };

export async function fetchUpstreamTransactionMetaHttp(params: {
  upstreamBaseUrl: string;
  upstreamSecret: string;
  transactionId: string;
}): Promise<UpstreamMetaFetchResult> {
  let metaRes: Response;
  try {
    metaRes = await fetch(
      `${params.upstreamBaseUrl}/api/mock-stripe/transactions/${encodeURIComponent(params.transactionId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${params.upstreamSecret}`,
        },
        signal: AbortSignal.timeout(5000),
      }
    );
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      decision: isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR",
      httpStatus: isTimeout ? 504 : 502,
      upstreamStatus: null,
      internalReason: isTimeout
        ? "Upstream transaction lookup timed out after 5000ms."
        : error instanceof Error
          ? `Upstream transaction lookup failed: ${error.message}`
          : "Upstream transaction lookup failed.",
      publicReason: "Upstream payment provider temporarily unavailable.",
    };
  }

  if (metaRes.status === 404) {
    return {
      ok: false,
      decision: "TARGET_REJECTED",
      httpStatus: 404,
      upstreamStatus: 404,
      internalReason: `MockTransaction "${params.transactionId}" not found.`,
      publicReason: "Target transaction could not be found.",
    };
  }

  if (!metaRes.ok) {
    return {
      ok: false,
      decision: "UPSTREAM_ERROR",
      httpStatus: 502,
      upstreamStatus: metaRes.status,
      internalReason: `Upstream transaction lookup failed with HTTP ${metaRes.status}.`,
      publicReason: "Upstream payment provider returned an error.",
    };
  }

  let metaJson: unknown = null;
  try {
    metaJson = await metaRes.json();
  } catch {
    metaJson = null;
  }

  const parsedMeta = UpstreamTransactionMetaSchema.safeParse(metaJson);
  if (!parsedMeta.success) {
    return {
      ok: false,
      decision: "UPSTREAM_ERROR",
      httpStatus: 502,
      upstreamStatus: metaRes.status,
      internalReason:
        "Upstream transaction lookup returned an invalid response payload.",
      publicReason: "Upstream payment provider returned an invalid payload.",
    };
  }

  return {
    ok: true,
    transaction: parsedMeta.data.transaction,
    upstreamStatus: metaRes.status,
  };
}

export type UpstreamRefundExecResult =
  | {
      ok: true;
      upstreamStatus: number;
      refund: z.infer<typeof UpstreamSuccessSchema>["refund"];
      transaction: Record<string, unknown>;
      idempotentReplay: boolean;
    }
  | {
      ok: false;
      decision: "TARGET_REJECTED" | "UPSTREAM_ERROR" | "UPSTREAM_TIMEOUT";
      httpStatus: number;
      upstreamStatus: number | null;
      internalReason: string;
      publicReason: string;
      targetError?: string;
    };

export async function executeUpstreamRefundHttp(params: {
  upstreamBaseUrl: string;
  upstreamSecret: string;
  transactionId: string;
  amountCents: number;
  idempotencyKey: string;
  simulatedError?: string;
}): Promise<UpstreamRefundExecResult> {
  const upstreamHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${params.upstreamSecret}`,
    "Idempotency-Key": params.idempotencyKey,
  };
  if (params.simulatedError) {
    upstreamHeaders["X-Mock-Simulate-Error"] = params.simulatedError;
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(
      `${params.upstreamBaseUrl}/api/mock-stripe/refund`,
      {
        method: "POST",
        headers: upstreamHeaders,
        body: JSON.stringify({
          transactionId: params.transactionId,
          amountCents: params.amountCents,
        }),
        signal: AbortSignal.timeout(5000),
      }
    );
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      decision: isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR",
      httpStatus: isTimeout ? 504 : 502,
      upstreamStatus: null,
      internalReason: isTimeout
        ? "Upstream payment provider timed out after 5000ms."
        : error instanceof Error
          ? `Upstream HTTP call failed: ${error.message}`
          : "Upstream HTTP call failed.",
      publicReason: isTimeout
        ? "Upstream payment provider timed out."
        : "Upstream payment provider error.",
    };
  }

  let upstreamData: unknown = null;
  try {
    upstreamData = await upstreamRes.json();
  } catch {
    upstreamData = null;
  }

  const upstreamErrorMsg =
    upstreamData &&
    typeof upstreamData === "object" &&
    "error" in upstreamData &&
    typeof (upstreamData as { error: unknown }).error === "string"
      ? (upstreamData as { error: string }).error
      : null;

  if (upstreamRes.status === 200) {
    const parsedSuccess = UpstreamSuccessSchema.safeParse(upstreamData);
    if (!parsedSuccess.success) {
      return {
        ok: false,
        decision: "UPSTREAM_ERROR",
        httpStatus: 502,
        upstreamStatus: upstreamRes.status,
        internalReason:
          "Upstream payment provider returned an invalid refund payload.",
        publicReason: "Upstream payment provider returned an invalid payload.",
      };
    }

    return {
      ok: true,
      upstreamStatus: 200,
      refund: parsedSuccess.data.refund,
      transaction: parsedSuccess.data.transaction,
      idempotentReplay: Boolean(parsedSuccess.data.idempotentReplay),
    };
  }

  if (
    upstreamRes.status === 400 ||
    upstreamRes.status === 404 ||
    upstreamRes.status === 409
  ) {
    const reason =
      upstreamErrorMsg ??
      `Upstream target rejected request with HTTP ${upstreamRes.status}.`;
    return {
      ok: false,
      decision: "TARGET_REJECTED",
      httpStatus: upstreamRes.status,
      upstreamStatus: upstreamRes.status,
      internalReason: reason,
      publicReason: reason,
      targetError: reason,
    };
  }

  return {
    ok: false,
    decision: "UPSTREAM_ERROR",
    httpStatus: 502,
    upstreamStatus: upstreamRes.status,
    internalReason:
      upstreamErrorMsg ??
      `Upstream payment provider error (HTTP ${upstreamRes.status}).`,
    publicReason: "Upstream payment provider error.",
  };
}
