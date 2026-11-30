import type { Sender } from "@prisma/client";
import nodemailer, { type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { decrypt } from "../../lib/crypto";

export interface OutgoingMail {
  to: string;
  subject: string;
  html: string;
  // We choose the Message-ID ourselves (built from the email id), so a retry after an unclear
  // SMTP timeout reuses the same id and can be traced. See the idempotency notes in README.
  messageId: string;
}

export interface SentMail {
  messageId: string;
  previewUrl: string | null; // Ethereal web link to view the message; null for non-Ethereal SMTP
}

type SmtpTransporter = Transporter<SMTPTransport.SentMessageInfo>;

// SMTP timeouts. nodemailer's defaults are up to 10 minutes, far longer than a BullMQ job lock,
// so a hung server would make the job look "stalled". Fail fast and let BullMQ retry instead.
const CONNECTION_TIMEOUT_MS = 10_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 20_000;

// One transporter per sender, reused across sends (it holds connection settings, not counters).
const transporters = new Map<string, SmtpTransporter>();

function getTransporter(sender: Sender): SmtpTransporter {
  const cached = transporters.get(sender.id);
  if (cached) return cached;

  const transporter = nodemailer.createTransport({
    host: sender.smtpHost,
    port: sender.smtpPort,
    secure: sender.smtpSecure,
    auth: { user: sender.smtpUser, pass: decrypt(sender.smtpPassEnc) },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
  transporters.set(sender.id, transporter);
  return transporter;
}

export async function sendMail(sender: Sender, mail: OutgoingMail): Promise<SentMail> {
  const info = await getTransporter(sender).sendMail({
    // Address object instead of a "Name <addr>" string: nodemailer handles quoting/escaping.
    from: { name: sender.name ?? sender.email, address: sender.email },
    to: mail.to,
    subject: mail.subject,
    html: mail.html,
    messageId: mail.messageId,
  });

  const previewUrl = nodemailer.getTestMessageUrl(info); // returns false when not sent via Ethereal
  return { messageId: info.messageId, previewUrl: previewUrl === false ? null : previewUrl };
}
