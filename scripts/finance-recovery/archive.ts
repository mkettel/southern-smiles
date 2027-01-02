import { CompactEncrypt, compactDecrypt, importPKCS8, importSPKI } from "jose";
import { gzipSync, gunzipSync } from "node:zlib";
import { invoiceRefs, missingOriginals, validateFile, type DocRef } from "../../lib/finance-originals";
export { invoiceReader } from "../../lib/finance-originals";
import { practice, sha, verifySource, type Source } from "./source";
import { verifiedWorkpapers, type Workpapers } from "./workpapers";
import { approvedMail, mailProof, type MailFile } from "./invoice-mail";

const purpose = "board-finance-v1";
const maxExpanded = 512 * 1024 * 1024;
const algorithm = "RSA-OAEP-256";
function references(s: Source) {
  const refs = invoiceRefs(JSON.parse(s.data.supply_invoice_events));
  return missingOriginals(refs, JSON.parse(s.data.accounting_invoice_files ?? "[]"), true);
}
type Doc = { key: string; sha256: string; content: string; mail?: MailFile["mail"] };
export type Archive = {
  version: 1;
  practice: string;
  source: Source;
  documents: Doc[];
  missing: string[];
  workpapers?: Workpapers;
};

export function documentCount(value: Archive) {
  return (
    (value.workpapers?.contents.length ?? 0) +
    value.documents.length +
    value.source.manifest
      .filter((t) => t.name === "accounting_invoice_files" || t.name === "accounting_adjustment_files")
      .reduce((sum, t) => sum + t.n, 0)
  );
}

export async function prepare(
  source: Source,
  get?: (r: DocRef) => Promise<Buffer>,
  local?: { directory?: string; sha256?: string },
): Promise<Archive> {
  verifySource(source);
  const mail = await approvedMail(
    JSON.parse(source.data.supply_invoice_events),
    JSON.parse(source.data.accounting_invoice_files ?? "[]"),
    local?.directory,
    local?.sha256,
  );
  const documents: Doc[] = [],
    missing: string[] = [];
  let bytes = 0;
  for (const ref of references(source)) {
    const recovered = mail.get(ref.key);
    if (recovered) {
      bytes += recovered.bytes.length;
      if (bytes > 200 * 1024 * 1024) throw Error("Archive requires segmentation");
      documents.push({
        key: ref.key,
        sha256: sha(recovered.bytes),
        content: recovered.bytes.toString("base64"),
        mail: recovered.mail,
      });
      mail.delete(ref.key);
      continue;
    }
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
  if (mail.size) throw Error("Unmatched recovered mail");
  return { version: 1, practice, source, documents, missing };
}

export function verifyArchive(archive: Archive) {
  if (archive.version !== 1 || archive.practice !== practice) throw Error("Wrong archive");
  verifySource(archive.source);
  if (archive.workpapers !== undefined) verifiedWorkpapers(archive.workpapers);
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
    if (file.mail !== undefined) mailProof.parse(file.mail);
    const data = Buffer.from(file.content, "base64");
    if (data.toString("base64") !== file.content || sha(data) !== file.sha256)
      throw Error("Attachment checksum mismatch");
    validateFile(ref, data);
  }
}

export async function seal(archive: Archive, publicKey: string) {
  verifyArchive(archive);
  const key = await importSPKI(publicKey, algorithm);
  const raw = JSON.stringify(archive);
  if (Buffer.byteLength(raw) > maxExpanded) throw Error("Archive requires segmentation before retention");
  return new CompactEncrypt(gzipSync(raw))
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
  const data = JSON.parse(gunzipSync(plaintext, { maxOutputLength: maxExpanded }).toString("utf8"));
  verifyArchive(data);
  return data;
}
