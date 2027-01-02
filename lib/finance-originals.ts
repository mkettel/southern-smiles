import { createHash } from "node:crypto";
import { Resend } from "resend";
import { z } from "zod";
import { OWNER_BANK_PRACTICE } from "./owner-bank-stats";

export const invoiceEvent = z.object({
  id: z.string().uuid(),
  practice_id: z.literal(OWNER_BANK_PRACTICE),
  resend_email_id: z.string().min(1).nullable(),
  attachment_count: z.number().int().nonnegative(),
  attachments: z.array(
    z.object({
      id: z.string().regex(/^[\w-]{1,998}$/),
      size: z.number().int().nonnegative().nullable(),
      filename: z.string().nullable(),
      content_type: z.string().nullable(),
    }),
  ),
});
export function invoiceRefs(rows: unknown) {
  const events = invoiceEvent.array().parse(rows);
  const output = events.flatMap((e) => {
    if (e.attachment_count !== e.attachments.length) throw Error("Missing invoice metadata");
    return e.attachments.map((a) => ({
      event: e.id,
      key: e.id + "/" + a.id,
      email: e.resend_email_id,
      ...a,
    }));
  });
  if (new Set(output.map((r) => r.key)).size !== output.length) throw Error("Duplicate attachment reference");
  return output;
}
export type DocRef = ReturnType<typeof invoiceRefs>[number];

const maxFile = 15 * 1024 * 1024;

export function validateFile(ref: DocRef, data: Buffer) {
  if (!data.length || data.length > maxFile || (ref.size !== null && data.length !== ref.size))
    throw Error("Attachment length mismatch");
  if (
    (ref.content_type === "application/pdf" || ref.filename?.toLowerCase().endsWith(".pdf")) &&
    (!data.subarray(0, 1024).includes("%PDF-") || !data.subarray(-2048).includes("%%EOF"))
  )
    throw Error("Unreadable PDF");
  if (
    (ref.content_type === "image/png" || ref.filename?.toLowerCase().endsWith(".png")) &&
    (!data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
      !data.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex")))
  )
    throw Error("Unreadable PNG");
}

export function invoiceReader(key: string) {
  const resend = new Resend(key);
  let next = 0;
  return async (ref: DocRef) => {
    if (!ref.email || !/^[\w-]+$/.test(ref.email) || !/^[\w-]+$/.test(ref.id))
      throw Error("Bad attachment ID");
    if (Date.now() < next) await new Promise((resolve) => setTimeout(resolve, next - Date.now()));
    next = Date.now() + 550;
    const { data } = await resend.emails.receiving.attachments.get({ emailId: ref.email, id: ref.id });
    if (
      !data?.download_url ||
      data.id !== ref.id ||
      data.size > maxFile ||
      (ref.size !== null && data.size !== ref.size)
    )
      throw Error("Missing attachment");
    const url = new URL(data.download_url);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !/(^|\.)(resend\.com|resend\.dev|amazonaws\.com)$/.test(url.hostname)
    )
      throw Error("Unexpected attachment host");
    const r = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!r.ok || !r.body || Number(r.headers.get("content-length")) > maxFile)
      throw Error("Unavailable attachment");
    const reader = r.body.getReader();
    const blocks: Buffer[] = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxFile) {
        await reader.cancel();
        throw Error("Oversize attachment");
      }
      blocks.push(Buffer.from(value));
    }
    if (length !== data.size) throw Error("Incomplete provider file");
    return Buffer.concat(blocks);
  };
}

export const originalRecord = z.object({
  practice_id: z.literal(OWNER_BANK_PRACTICE),
  event_id: z.string().uuid(),
  attachment_id: z.string().min(1),
  byte_length: z.number().int().positive().max(maxFile),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const fileSchema = originalRecord.extend({ content_base64: z.string().min(1) });
export type InvoiceFile = z.output<typeof fileSchema>;
export function original(ref: DocRef, bytes: Buffer): InvoiceFile {
  validateFile(ref, bytes);
  return {
    practice_id: OWNER_BANK_PRACTICE,
    event_id: ref.event,
    attachment_id: ref.id,
    byte_length: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    content_base64: bytes.toString("base64"),
  };
}

export function readOriginal(ref: DocRef, row: unknown) {
  const file = fileSchema.parse(row);
  const bytes = Buffer.from(file.content_base64, "base64");
  if (
    file.event_id !== ref.event ||
    file.attachment_id !== ref.id ||
    file.byte_length !== bytes.length ||
    bytes.toString("base64") !== file.content_base64 ||
    createHash("sha256").update(bytes).digest("hex") !== file.sha256
  )
    throw Error("Invalid original file");
  validateFile(ref, bytes);
  return bytes;
}

export function missingOriginals(refs: DocRef[], rows: unknown, checkContent = false) {
  const missing = new Map(refs.map((r) => [r.key, r]));
  for (const row of (checkContent ? fileSchema : originalRecord).array().parse(rows)) {
    const key = row.event_id + "/" + row.attachment_id;
    const ref = missing.get(key);
    if (!ref || (ref.size !== null && ref.size !== row.byte_length)) throw Error("Invalid invoice reference");
    if (checkContent) readOriginal(ref, row);
    missing.delete(key);
  }
  return [...missing.values()];
}

// Report individual failures without logging URLs, contents or provider exceptions.
// The DB's unique key makes concurrent webhook and admin retries harmless.
export async function preserveOriginals(
  refs: DocRef[],
  read: (ref: DocRef) => Promise<Buffer>,
  store: (file: InvoiceFile) => Promise<void>,
) {
  let saved = 0;
  for (const ref of refs) {
    try {
      const file = original(ref, await read(ref));
      await store(file);
      saved++;
    } catch {
      continue;
    }
  }
  return { saved, missing: refs.length - saved };
}
