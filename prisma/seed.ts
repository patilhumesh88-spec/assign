import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

function hashKey(rawKey: string): string {
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

const DEV_AGENT_KEYS = [
  {
    agentId: "support-agent-01",
    name: "Support Refund Agent",
    rawKey: "rg_agent_support_01",
  },
  {
    agentId: "rogue-agent-01",
    name: "Rogue Policy Test Agent",
    rawKey: "rg_agent_rogue_01",
  },
  {
    agentId: "rogue-loop-01",
    name: "Rogue Loop Test Agent",
    rawKey: "rg_agent_loop_01",
  },
] as const;

const SAMPLE_TRANSACTIONS = [
  { id: "txn_rg_01", customerEmail: "alice.chen@acme.io", amountCents: 2500 },
  { id: "txn_rg_02", customerEmail: "marcus.reed@northstar.co", amountCents: 3500 },
  { id: "txn_rg_03", customerEmail: "priya.patel@brightlabs.dev", amountCents: 4500 },
  { id: "txn_rg_04", customerEmail: "lucas.meyer@cloudnine.app", amountCents: 6000 },
  { id: "txn_rg_05", customerEmail: "sofia.rossi@verve.design", amountCents: 8500 },
  { id: "txn_rg_06", customerEmail: "noah.kim@kinetix.ai", amountCents: 11000 },
  { id: "txn_rg_07", customerEmail: "elena.vance@horizon.org", amountCents: 14000 },
  { id: "txn_rg_08", customerEmail: "devon.brooks@summit.io", amountCents: 22500 },
  { id: "txn_rg_09", customerEmail: "hannah.wright@apexcorp.com", amountCents: 40000 },
  { id: "txn_rg_10", customerEmail: "omar.farooq@zenith.net", amountCents: 60000 },
] as const;

const SAMPLE_FEATURE_FLAGS = [
  {
    key: "checkout_ai_discounts",
    enabled: false,
    rolloutPercent: 0,
    description: "AI-applied dynamic discounts during Stripe checkout",
  },
  {
    key: "instant_payouts",
    enabled: true,
    rolloutPercent: 25,
    description: "Instant bank payouts for verified merchants",
  },
  {
    key: "beta_pricing_tier",
    enabled: false,
    rolloutPercent: 10,
    description: "Self-serve enterprise usage pricing tier",
  },
  {
    key: "legacy_billing_fallback",
    enabled: true,
    rolloutPercent: 100,
    description: "Fallback billing pipeline during invoice retries",
  },
] as const;

async function main() {
  await prisma.controlPlaneAudit.deleteMany();
  await prisma.approvalRequest.deleteMany();
  await prisma.stateSnapshot.deleteMany();
  await prisma.actionLog.deleteMany();
  await prisma.mockRefund.deleteMany();

  await prisma.policyRule.upsert({
    where: { name: "default-refund-guard" },
    update: {
      maxRefundCents: 15000,
      hardBlockRefundCents: 30000,
      maxActionsPerMinute: 5,
      maxRollingSpendCents: 30000,
      rollingWindowMinutes: 60,
      enforcementMode: "ENFORCE",
      globalKillSwitch: false,
      active: true,
    },
    create: {
      name: "default-refund-guard",
      maxRefundCents: 15000,
      hardBlockRefundCents: 30000,
      maxActionsPerMinute: 5,
      maxRollingSpendCents: 30000,
      rollingWindowMinutes: 60,
      enforcementMode: "ENFORCE",
      globalKillSwitch: false,
      active: true,
    },
  });

  for (const key of DEV_AGENT_KEYS) {
    await prisma.agentKey.upsert({
      where: { agentId: key.agentId },
      update: {
        name: key.name,
        keyHash: hashKey(key.rawKey),
        active: true,
        killed: false,
      },
      create: {
        agentId: key.agentId,
        name: key.name,
        keyHash: hashKey(key.rawKey),
        active: true,
        killed: false,
      },
    });
  }

  for (const txn of SAMPLE_TRANSACTIONS) {
    await prisma.mockTransaction.upsert({
      where: { id: txn.id },
      update: {
        customerEmail: txn.customerEmail,
        amountCents: txn.amountCents,
        currency: "USD",
        refundedCents: 0,
        status: "PAID",
      },
      create: {
        id: txn.id,
        customerEmail: txn.customerEmail,
        amountCents: txn.amountCents,
        currency: "USD",
        refundedCents: 0,
        status: "PAID",
      },
    });
  }

  for (const flag of SAMPLE_FEATURE_FLAGS) {
    await prisma.mockFeatureFlag.upsert({
      where: { key: flag.key },
      update: {
        enabled: flag.enabled,
        rolloutPercent: flag.rolloutPercent,
        description: flag.description,
      },
      create: {
        key: flag.key,
        enabled: flag.enabled,
        rolloutPercent: flag.rolloutPercent,
        description: flag.description,
      },
    });
  }

  console.log(
    `Seeded 1 PolicyRule, ${DEV_AGENT_KEYS.length} AgentKey(s), ${SAMPLE_TRANSACTIONS.length} MockTransaction rows, and ${SAMPLE_FEATURE_FLAGS.length} MockFeatureFlag rows.`
  );
}

main()
  .catch((error) => {
    console.error("Failed to seed database:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
