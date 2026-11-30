// Manual crash/restart test (see docs/restart-test.md for the full checklist).
//
//   npm run restart-test -- schedule [count=50] [delayMs=5000] [startInSec=15]
//       Schedules `count` emails `delayMs` apart and prints the batch id.
//   npm run restart-test -- check <batchId>
//       Proves "no loss, no duplicates" three ways: Postgres statuses, BullMQ job states, and the
//       actual Ethereal mailboxes over IMAP (what the SMTP server really received).
import { ImapFlow } from "imapflow";
import { decrypt } from "../src/lib/crypto";
import { prisma } from "../src/lib/prisma";
import { redis } from "../src/lib/redis";
import { scheduleBatch } from "../src/modules/emails/service";
import { messageIdFor } from "../src/modules/senders/mailer";
import { emailQueue, emailQueueConnection } from "../src/queue/emailQueue";

const TEST_USER = { googleId: "restart-test-user", email: "restart-test@localhost", name: "Restart Test" };

function intArg(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer, got "${value}"`);
  return n;
}

async function schedule(args: string[]): Promise<boolean> {
  const count = intArg(args[0], 50, "count");
  const delayMs = intArg(args[1], 5000, "delayMs");
  const startInSec = intArg(args[2], 15, "startInSec");

  const user = await prisma.user.upsert({ where: { googleId: TEST_USER.googleId }, update: {}, create: TEST_USER, select: { id: true } });
  const startAt = new Date(Date.now() + startInSec * 1000);
  const result = await scheduleBatch(user.id, {
    subject: `Restart test ${startAt.toISOString()}`,
    body: "<p>Restart test email. Each recipient must receive this exactly once.</p>",
    recipients: Array.from({ length: count }, (_, i) => `restart${i + 1}@example.com`),
    startAt,
    delayMs,
    hourlyLimit: 10_000, // this test is about restarts, not rate limits
  });

  const lastAt = new Date(startAt.getTime() + (count - 1) * delayMs);
  console.log(`batchId:     ${result.batchId}  (${result.outcome})`);
  console.log(`emails:      ${result.total}, ${delayMs} ms apart`);
  console.log(`first send:  ${startAt.toLocaleTimeString()}`);
  console.log(`last send:   ${lastAt.toLocaleTimeString()} (planned)`);
  console.log(`then run:    npm run restart-test -- check ${result.batchId}`);
  return true;
}

// Counts how many times each of our Message-IDs is in a sender's Ethereal mailbox.
// Ethereal keeps every message an account sends, and its IMAP login is the same as SMTP.
async function countInMailbox(
  sender: { smtpHost: string; smtpUser: string; smtpPassEnc: string },
  wanted: Set<string>,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const client = new ImapFlow({
    host: sender.smtpHost.replace(/^smtp\./, "imap."), // smtp.ethereal.email -> imap.ethereal.email
    port: 993,
    secure: true,
    auth: { user: sender.smtpUser, pass: decrypt(sender.smtpPassEnc) },
    logger: false,
  });
  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    for await (const message of client.fetch("1:*", { envelope: true })) {
      const id = message.envelope?.messageId;
      if (id && wanted.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  } finally {
    lock.release();
    await client.logout();
  }
  return counts;
}

async function check(args: string[]): Promise<boolean> {
  const batchId = args[0];
  if (!batchId) throw new Error("Usage: npm run restart-test -- check <batchId>");

  const emails = await prisma.email.findMany({
    where: { batchId },
    select: { id: true, status: true, messageId: true, lastError: true, sender: true },
    orderBy: { sequence: "asc" },
  });
  if (emails.length === 0) throw new Error(`No emails found for batch ${batchId}`);

  // 1. Postgres
  const byStatus = new Map<string, number>();
  for (const e of emails) byStatus.set(e.status, (byStatus.get(e.status) ?? 0) + 1);
  const sent = emails.filter((e) => e.status === "SENT");
  const distinctMessageIds = new Set(sent.map((e) => e.messageId)).size;
  console.log(`Postgres     total=${emails.length} ${[...byStatus].map(([s, n]) => `${s}=${n}`).join(" ")} distinctMessageIds=${distinctMessageIds}`);
  for (const e of emails.filter((x) => x.status === "FAILED")) console.log(`  FAILED ${e.id}: ${e.lastError}`);

  // 2. BullMQ
  const jobStates = new Map<string, number>();
  for (const e of emails) {
    const state = await emailQueue.getJobState(e.id);
    jobStates.set(state, (jobStates.get(state) ?? 0) + 1);
  }
  console.log(`BullMQ jobs  ${[...jobStates].map(([s, n]) => `${s}=${n}`).join(" ")}`);

  // 3. What the SMTP server actually received (one IMAP login per sender used by this batch).
  const wanted = new Set(emails.map((e) => messageIdFor(e.id)));
  const delivered = new Map<string, number>();
  const senders = new Map(emails.map((e) => [e.sender.id, e.sender]));
  for (const sender of senders.values()) {
    for (const [id, n] of await countInMailbox(sender, wanted)) delivered.set(id, (delivered.get(id) ?? 0) + n);
  }
  const duplicates = [...delivered].filter(([, n]) => n > 1);
  const totalDelivered = [...delivered.values()].reduce((a, b) => a + b, 0);
  const missing = emails.filter((e) => !delivered.has(messageIdFor(e.id)));
  console.log(`Ethereal     messages=${totalDelivered} uniqueEmails=${delivered.size} duplicates=${duplicates.length} notReceived=${missing.length}`);
  for (const [id, n] of duplicates) console.log(`  DUPLICATE ${id} received ${n} times`);

  const allSent = sent.length === emails.length;
  const pass = allSent && distinctMessageIds === emails.length && duplicates.length === 0 && totalDelivered === emails.length;
  console.log(pass ? "RESULT: PASS (every email sent exactly once)" : "RESULT: NOT YET / FAIL (see counts above)");
  return pass;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  let ok: boolean;
  if (command === "schedule") ok = await schedule(args);
  else if (command === "check") ok = await check(args);
  else throw new Error("Usage: npm run restart-test -- schedule [count] [delayMs] [startInSec] | check <batchId>");
  process.exitCode = ok ? 0 : 1;
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await emailQueue.close();
    await Promise.allSettled([emailQueueConnection.quit(), redis.quit(), prisma.$disconnect()]);
  });
