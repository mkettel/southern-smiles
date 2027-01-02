import { CompactEncrypt, compactDecrypt, importPKCS8, importSPKI } from "jose";
import { gzipSync, gunzipSync } from "node:zlib";
import { Resend } from "resend";
import { z } from "zod";
import { practice, sha, verifySource, type Source } from "./source";

const purpose = "board-finance-v1";
const algorithm = "RSA-OAEP-256";
const refSchema = z.object({
  id: z.string().uuid(),
  resend_email_id: z.string().min(1).nullable(),
  attachment_count: z.number().int().nonnegative(),
  attachments: z.array(
    z.object({
      id: z.string().min(1),
      size: z.number().int().nonnegative().nullable(),
      filename: z.string().nullable(),
      content_type: z.string().nullable(),
    }),
  ),
});
function references(s: Source) {
  const events = refSchema.array().parse(JSON.parse(s.data.supply_invoice_events));
  const output = events.flatMap((e) => {
    if (e.attachment_count !== e.attachments.length) throw Error("Missing invoice metadata");
    return e.attachments.map((a) => ({ key: e.id + "/" + a.id, email: e.resend_email_id, ...a }));
  });
  if (new Set(output.map((r) => r.key)).size !== output.length) throw Error("Duplicate attachment reference");
  return output;
}
type DocRef = ReturnType<typeof references>[number];
type Doc = { key: string; sha256: string; content: string };
export type Archive = { version: 1; practice: string; source: Source; documents: Doc[]; missing: string[] };
const maxFile = 32 * 1024 * 1024;

function validateFile(ref: DocRef, data: Buffer) {
  if (!data.length || data.length > maxFile || (ref.size !== null && data.length !== ref.size))
    throw Error("Attachment length mismatch");
  if (
    (ref.content_type === "application/pdf" || ref.filename?.toLowerCase().endsWith(".pdf")) &&
    (!data.subarray(0, 1024).includes("%PDF-") || !data.subarray(-2048).includes("%%EOF"))
  )
    throw Error("Unreadable PDF");
}

export function invoiceReader(key: string) {
  const resend = new Resend(key);
  return async (ref: DocRef) => {
    if (!ref.email || !/^[\w-]+$/.test(ref.email) || !/^[\w-]+$/.test(ref.id))
      throw Error("Bad attachment ID");
    const { data } = await resend.emails.receiving.attachments.get({ emailId: ref.email, id: ref.id });
    if (!data?.download_url || data.id !== ref.id) throw Error("Missing attachment");
    const url = new URL(data.download_url);
    if (url.protocol !== "https:" || !/(^|\.)(resend\.com|resend\.dev|amazonaws\.com)$/.test(url.hostname))
      throw Error("Unexpected attachment host");
    const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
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
    return Buffer.concat(blocks);
  };
}

export async function prepare(source: Source, get?: (r: DocRef) => Promise<Buffer>): Promise<Archive> {
  verifySource(source);
  const documents: Doc[] = [],
    missing: string[] = [];
  let bytes = 0;
  for (const ref of references(source)) {
    if (!get) {
      missing.push(ref.key);
      continue;
    }
    try {
      const file = await get(ref);
      validateFile(ref, file);
      if (bytes + file.length > 200 * 1024 * 1024) throw Error("Archive requires segmentation");
      bytes += file.length;
      documents.push({ key: ref.key, sha256: sha(file), content: file.toString("base64") });
    } catch {
      missing.push(ref.key);
    }
  }
  return { version: 1, practice, source, documents, missing };
}

export function verifyArchive(archive: Archive) {
  if (archive.version !== 1 || archive.practice !== practice) throw Error("Wrong archive");
  verifySource(archive.source);
  const refs = references(archive.source);
  const files = new Map(archive.documents.map((f) => [f.key, f]));
  const missing = new Set(archive.missing);
  if (
    refs.length !== archive.documents.length + archive.missing.length ||
    missing.size !== archive.missing.length ||
    files.size !== archive.documents.length
  )
    throw Error("Incomplete attachment inventory");
  for (const ref of refs) {
    const file = files.get(ref.key);
    if (!file && missing.has(ref.key)) continue;
    if (!file || missing.has(ref.key)) throw Error("Untracked attachment");
    const data = Buffer.from(file.content, "base64");
    if (sha(data) !== file.sha256) throw Error("Attachment checksum mismatch");
    validateFile(ref, data);
  }
}

export async function seal(archive: Archive, publicKey: string) {
  verifyArchive(archive);
  const key = await importSPKI(publicKey, algorithm);
  return new CompactEncrypt(gzipSync(JSON.stringify(archive)))
    .setProtectedHeader({ alg: algorithm, enc: "A256GCM", typ: purpose })
    .encrypt(key);
}

export async function openArchive(encrypted: string, privateKey: string): Promise<Archive> {
  const key = await importPKCS8(privateKey, algorithm);
  const { plaintext, protectedHeader } = await compactDecrypt(encrypted, key, {
    keyManagementAlgorithms: [algorithm],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  if (protectedHeader.typ !== purpose) throw Error("Unexpected archive format");
  const data = JSON.parse(gunzipSync(plaintext, { maxOutputLength: 512 * 1024 * 1024 }).toString("utf8"));
  verifyArchive(data);
  return data;
}
