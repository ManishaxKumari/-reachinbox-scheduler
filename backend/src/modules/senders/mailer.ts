import type { Sender } from "@prisma/client";
import nodemailer from "nodemailer";
import { decrypt } from "../../lib/crypto";

export interface OutgoingMail {
  to: string;
  subject: string;
  html: string;
  // We choose the Message-ID ourselves (built from the email id), so a retry after an unclear
  // SMTP timeout reuses the same id and the duplicate can be traced. See messageIdFor().
  messageId: string;
}

export interface SentMail {
  messageId: string;
  previewUrl: string | null; // Ethereal web link to view the message; null for non-Ethereal SMTP
}

// SMTP timeouts. nodemailer's defaults are up to 10 minutes, far longer than a BullMQ job lock,
// so a hung server would make the job look "stalled". Fail fast and let BullMQ retry instead.
// Worst case per send is about 10 + 10 + 20 = 40 s, kept below the worker's lockDuration.
const CONNECTION_TIMEOUT_MS = 10_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 20_000;

// Stable Message-ID for an email: the same email always gets the same id, on every attempt.
export function messageIdFor(emailId: string): string {
  return `<${emailId}@reachinbox.local>`;
}

export async function sendMail(sender: Sender, mail: OutgoingMail): Promise<SentMail> {
  // A new transporter per send keeps this module free of shared mutable state. A non-pooled
  // nodemailer transporter opens a new SMTP connection for every message anyway, so caching it saves nothing.
  const transporter = nodemailer.createTransport({
    host: sender.smtpHost,
    port: sender.smtpPort,
    secure: sender.smtpSecure,
    auth: { user: sender.smtpUser, pass: decrypt(sender.smtpPassEnc) },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });

  try {
    const info = await transporter.sendMail({
      // Address object instead of a "Name <addr>" string: nodemailer handles quoting/escaping.
      from: { name: sender.name ?? sender.email, address: sender.email },
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
      messageId: mail.messageId,
    });
    const previewUrl = nodemailer.getTestMessageUrl(info); // false when not sent via Ethereal
    return { messageId: info.messageId, previewUrl: previewUrl === false ? null : previewUrl };
  } finally {
    transporter.close();
  }
}
