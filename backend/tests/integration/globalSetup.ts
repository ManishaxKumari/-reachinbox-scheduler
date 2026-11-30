// Runs once before the integration tests: makes sure the separate test database exists and has
// the current schema (the same migrations as production, applied with `prisma migrate deploy`).
import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { TEST_DATABASE_URL } from "../testEnv.mjs";

export default async function setup(): Promise<void> {
  const databaseName = new URL(TEST_DATABASE_URL).pathname.slice(1);
  const adminUrl = TEST_DATABASE_URL.replace(/\/[^/]+$/, "/postgres");

  const admin = new PrismaClient({ datasourceUrl: adminUrl });
  try {
    const existing = await admin.$queryRaw<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datname = ${databaseName}`;
    if (existing.length === 0) {
      // Identifiers cannot be bound as parameters; the name is a constant from testEnv, not user input.
      await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}"`);
    }
  } finally {
    await admin.$disconnect();
  }

  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "ignore",
  });
}
