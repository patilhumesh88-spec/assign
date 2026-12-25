import { NextResponse } from "next/server";
import { parseJsonBody, zodValidationError } from "@/lib/http";
import { verifyMockStripeAuth } from "@/lib/mock-stripe/auth";
import { executeMockRefund, MockStripeError } from "@/lib/mock-stripe/service";
import { MockRefundRequestSchema } from "@/lib/snapshot/schemas";

export const dynamic = "force-dynamic";

function delayWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      resolve(false);
    }

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function POST(request: Request) {
  const authError = verifyMockStripeAuth(request);
  if (authError) return authError;

  const simulatedError =
    process.env.NODE_ENV !== "production"
      ? request.headers.get("x-mock-simulate-error")?.trim().toLowerCase()
      : undefined;

  if (simulatedError === "500") {
    return NextResponse.json(
      { error: "Simulated upstream Stripe 500 error" },
      { status: 500 }
    );
  }

  if (simulatedError === "timeout") {
    const completed = await delayWithAbort(6500, request.signal);
    if (!completed) {
      return NextResponse.json(
        { error: "Client aborted during simulated timeout" },
        { status: 499 }
      );
    }
    return NextResponse.json(
      { error: "Simulated upstream timeout" },
      { status: 504 }
    );
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.trim();
  if (!idempotencyKey) {
    return NextResponse.json(
      { error: "Idempotency-Key header is required" },
      { status: 400 }
    );
  }

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = MockRefundRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return zodValidationError(parsed.error);
  }

  try {
    const result = await executeMockRefund({
      ...parsed.data,
      idempotencyKey,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof MockStripeError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode }
      );
    }
    console.error("Unexpected mock-stripe refund error:", error);
    return NextResponse.json(
      { error: "Failed to execute mock refund" },
      { status: 500 }
    );
  }
}
