import { prisma } from "@/lib/db";

export class MockFlagError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "MockFlagError";
  }
}

export async function listMockFeatureFlags() {
  return prisma.mockFeatureFlag.findMany({
    orderBy: { key: "asc" },
  });
}

export async function getMockFeatureFlagByKey(key: string) {
  return prisma.mockFeatureFlag.findUnique({
    where: { key },
  });
}

export async function updateMockFeatureFlag(params: {
  key: string;
  enabled: boolean;
  rolloutPercent: number;
}) {
  if (
    !Number.isInteger(params.rolloutPercent) ||
    params.rolloutPercent < 0 ||
    params.rolloutPercent > 100
  ) {
    throw new MockFlagError(
      400,
      "rolloutPercent must be an integer between 0 and 100."
    );
  }

  const existing = await prisma.mockFeatureFlag.findUnique({
    where: { key: params.key },
  });

  if (!existing) {
    throw new MockFlagError(404, `MockFeatureFlag "${params.key}" not found.`);
  }

  return prisma.mockFeatureFlag.update({
    where: { key: params.key },
    data: {
      enabled: params.enabled,
      rolloutPercent: params.rolloutPercent,
    },
  });
}
