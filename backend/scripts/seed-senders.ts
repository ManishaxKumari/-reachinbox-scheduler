// Creates N Ethereal test SMTP accounts and stores them as senders (password encrypted).
// Usage: npm run seed:senders -- 3
import nodemailer from "nodemailer";
import { encrypt } from "../src/lib/crypto";
import { prisma } from "../src/lib/prisma";

// By default nodemailer caches the first test account and returns that same account on every
// later createTestAccount() call in this process. We want N different mailboxes, so turn the cache off.
process.env.ETHEREAL_CACHE = "false";

const DEFAULT_COUNT = 3;
const MAX_COUNT = 10; // Ethereal accounts are created through a public API; don't flood it

function parseCount(arg: string | undefined): number {
  if (arg === undefined) return DEFAULT_COUNT;
  const count = Number(arg);
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
    throw new Error(`Count must be an integer from 1 to ${MAX_COUNT}, got "${arg}"`);
  }
  return count;
}

async function main(): Promise<void> {
  const count = parseCount(process.argv[2]);
  const existing = await prisma.sender.count();

  for (let i = 1; i <= count; i++) {
    // Calls Ethereal's API, which returns a new throwaway SMTP mailbox (it never delivers to real inboxes).
    const account = await nodemailer.createTestAccount();
    const sender = await prisma.sender.create({
      data: {
        email: account.user,
        name: `Ethereal Sender ${existing + i}`,
        smtpHost: account.smtp.host,
        smtpPort: account.smtp.port,
        smtpSecure: account.smtp.secure,
        smtpUser: account.user,
        smtpPassEnc: encrypt(account.pass), // the plain password is never stored or printed
      },
    });
    console.log(`Created sender ${sender.email} (${sender.id})`);
  }

  console.log(`Done. Total senders: ${await prisma.sender.count()}`);
}

main()
  .catch((err: unknown) => {
    console.error("Seeding failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
