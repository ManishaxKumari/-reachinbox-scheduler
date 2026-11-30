// Sends one email through the first seeded sender and prints the Ethereal preview link.
// Usage: npm run send:test                      (sends to the sender's own address)
//        npm run send:test -- someone@example.com
import { randomUUID } from "node:crypto";
import { prisma } from "../src/lib/prisma";
import { messageIdFor, sendMail } from "../src/modules/senders/mailer";

async function main(): Promise<void> {
  const sender = await prisma.sender.findFirst({ orderBy: { createdAt: "asc" } });
  if (!sender) throw new Error("No senders found. Run: npm run seed:senders");

  const to = process.argv[2] ?? sender.email;
  const result = await sendMail(sender, {
    to,
    subject: "ReachInbox scheduler test email",
    html: `<p>Test email sent at ${new Date().toISOString()} from <b>${sender.email}</b>.</p>`,
    messageId: messageIdFor(`test-${randomUUID()}`),
  });

  console.log(`From:       ${sender.email}`);
  console.log(`To:         ${to}`);
  console.log(`Message-ID: ${result.messageId}`);
  console.log(`Preview:    ${result.previewUrl ?? "(not an Ethereal account)"}`);
}

main()
  .catch((err: unknown) => {
    console.error("Send failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
