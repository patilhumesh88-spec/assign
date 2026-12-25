import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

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

async function main() {
  await prisma.policyRule.upsert({
    where: { name: "default-refund-guard" },
    update: {
      maxRefundCents: 15000,
      maxActionsPerMinute: 5,
      active: true,
    },
    create: {
      name: "default-refund-guard",
      maxRefundCents: 15000,
      maxActionsPerMinute: 5,
      active: true,
    },
  });

  for (const txn of SAMPLE_TRANSACTIONS) {
    await prisma.mockTransaction.upsert({
      where: { id: txn.id },
      update: {
        customerEmail: txn.customerEmail,
        amountCents: txn.amountCents,
        status: "PAID",
      },
      create: {
        id: txn.id,
        customerEmail: txn.customerEmail,
        amountCents: txn.amountCents,
        status: "PAID",
      },
    });
  }

  console.log(
    `Seeded 1 PolicyRule and ${SAMPLE_TRANSACTIONS.length} MockTransaction rows.`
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
