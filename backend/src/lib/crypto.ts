import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "../config/env";

// AES-256-GCM: encrypts and also authenticates. If anyone edits the stored value,
// decryption throws instead of silently returning garbage.
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12; // 96-bit IV is the standard size for GCM
const FORMAT_VERSION = "v1"; // stored with the value so the format can change later without breaking old rows

// ENCRYPTION_KEY is validated as 64 hex chars in env.ts, so this is exactly 32 bytes (256 bits).
const key = Buffer.from(env.ENCRYPTION_KEY, "hex");

// Stored as "v1:<iv>:<authTag>:<ciphertext>", each part base64. Safe to keep in a TEXT column.
export function encrypt(plaintext: string): string {
  // A fresh random IV every time: reusing an IV with the same key breaks GCM's security.
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag(); // 16-byte checksum that proves the ciphertext was not changed
  return [FORMAT_VERSION, iv.toString("base64"), authTag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decrypt(payload: string): string {
  const [version, ivB64, tagB64, dataB64] = payload.split(":");
  if (version !== FORMAT_VERSION || !ivB64 || !tagB64 || dataB64 === undefined) {
    throw new Error("Encrypted value has an unknown format");
  }
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  // final() throws if the auth tag does not match (wrong key or tampered data).
  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
