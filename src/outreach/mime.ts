/** Pure-Node RFC 2822 multipart MIME for the Gmail API. No mail dependency, no secrets in logs. */
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";

export type MimeAttachment = { filename: string; data: Buffer; contentType?: string };
export type MimeInput = {
  to: string;
  subject: string;
  body: string;
  from?: string;
  attachment?: MimeAttachment;
  inReplyTo?: string;
  references?: string;
  /** A previously persisted RFC 2822 Message-ID, so follow-ups can thread reliably. */
  messageId?: string;
};

/** A stable RFC 2822 Message-ID from a lead id and recipient, stored so follow-ups can reference it. */
export function messageIdFor(seed: string, domain = "jev.local"): string {
  return `<${createHash("sha1").update(seed).digest("hex").slice(0, 24)}@${domain}>`;
}

/** A header value may never contain a line break, whatever the writer produced. */
export function header(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("a mail header contains a line break");
  return value.trim();
}

const encodedWord = (value: string) => /^[\x20-\x7e]+$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
const wrap = (s: string) => s.match(/.{1,76}/g)?.join("\r\n") ?? "";
const base64 = (s: string | Buffer) => wrap(Buffer.isBuffer(s) ? s.toString("base64") : Buffer.from(s, "utf8").toString("base64"));

/** Builds a multipart/mixed message and returns the base64url form the Gmail API expects. */
export function buildMime(input: MimeInput): { raw: string; rawBase64Url: string; messageId: string } {
  const to = header(input.to);
  const subject = header(input.subject);
  const boundary = `jev_${randomBytes(12).toString("hex")}`;
  const messageId = header(input.messageId ?? `<${Date.now()}.${randomBytes(8).toString("hex")}@jev.local>`);
  const lines = [
    ...(input.from ? [`From: ${header(input.from)}`] : []),
    `To: ${to}`,
    `Subject: ${encodedWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${header(input.inReplyTo)}`] : []),
    ...(input.references ? [`References: ${header(input.references)}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64(input.body),
  ];
  if (input.attachment) {
    const cleanName = path.basename(header(input.attachment.filename)).replace(/["\\]/g, "");
    lines.push(
      `--${boundary}`,
      `Content-Type: ${header(input.attachment.contentType ?? "application/pdf")}; name="${encodedWord(cleanName)}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${encodedWord(cleanName)}"`,
      "",
      base64(input.attachment.data),
    );
  }
  lines.push(`--${boundary}--`, "");
  const raw = lines.join("\r\n");
  return { raw, rawBase64Url: Buffer.from(raw, "utf8").toString("base64url"), messageId };
}
