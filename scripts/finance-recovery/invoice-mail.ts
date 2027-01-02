import path from "node:path";
import PostalMime, { addressParser } from "postal-mime";
import { z } from "zod";
import { invoiceEvent, invoiceRefs, originalRecord, validateFile } from "../../lib/finance-originals";
import { checkedLocal, privateFolder } from "./local-files";
import { practice, sha } from "./source";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const index = z.strictObject({
  version: z.literal(1),
  practice: z.literal(practice),
  messages: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,130}\.eml$/),
        sha256: digest,
      }),
    )
    .min(1)
    .max(1000),
});
const event = invoiceEvent.extend({
  source_message_id: z.string().nullish(),
  from_address: z.string().nullish(),
});
export const mailProof = z.strictObject({ message_sha256: digest, index_sha256: digest });
export type MailFile = { bytes: Buffer; mail: z.infer<typeof mailProof> };
function messageId(s?: string | null) {
  const text = s?.trim();
  if (!text) return;
  const bare = text.startsWith("<") && text.endsWith(">") ? text.slice(1, -1) : text;
  return /^[^@<>\s]+@[^@<>\s]+$/.test(bare) ? bare : undefined;
}

// Only an explicit, independently pinned set of original practice exports.
// Never inspect a mailbox, follow remote links or trust filenames as paths.
export async function approvedMail(events: unknown, stored: unknown, dir?: string, pin?: string) {
  const files = new Map<string, MailFile>();
  if (dir === undefined && pin === undefined) return files;
  if (!dir || !pin) throw Error("Incomplete mail configuration");
  const root = privateFolder(dir);
  const list = index.parse(
    JSON.parse(checkedLocal(path.join(root, "original-mail.json"), pin, 1024 * 1024).toString("utf8")),
  );
  const source = event.array().parse(events);
  const existing = new Map(
    originalRecord
      .array()
      .parse(stored)
      .map((f) => [f.event_id + "/" + f.attachment_id, f.sha256]),
  );
  const names = new Set<string>(),
    ids = new Set<string>();
  let total = 0;
  for (const selected of list.messages) {
    const name = selected.name.toLowerCase();
    if (names.has(name)) throw Error("Repeated mail export");
    names.add(name);
    const raw = checkedLocal(path.join(root, selected.name), selected.sha256, 25 * 1024 * 1024);
    if ((total += raw.length) > 200 * 1024 * 1024) throw Error("Mail inventory too large");
    const mail = await PostalMime.parse(raw, {
      maxNestingDepth: 12,
      maxHeadersSize: 128 * 1024,
      forceRfc822Attachments: true,
      attachmentEncoding: "arraybuffer",
    });
    const header = (key: string) => {
      const values = mail.headers.filter((h) => h.key === key);
      if (values.length !== 1) throw Error("Ambiguous mail headers");
      return values[0].value;
    };
    const id = messageId(header("message-id"));
    if (!id || ids.has(id)) throw Error("Unverified message ID");
    ids.add(id);
    const matches = source.filter((e) => messageId(e.source_message_id) === id);
    const sender = addressParser(header("from"));
    const row = matches[0];
    if (
      matches.length !== 1 ||
      sender.length !== 1 ||
      !sender[0].address ||
      sender[0].address.toLowerCase() !== row.from_address?.trim().toLowerCase()
    )
      throw Error("No unique practice message");
    const refs = invoiceRefs([row]);
    if (!refs.length || refs.length !== mail.attachments.length) throw Error("Attachment inventory differs");
    const used = new Set<number>();
    for (const ref of refs) {
      if (!ref.filename || !ref.size || !["application/pdf", "image/png"].includes(ref.content_type ?? ""))
        throw Error("Insufficient attachment evidence");
      const candidates = mail.attachments
        .map((a, i) => ({ a, i }))
        .filter(
          ({ a }) =>
            a.filename === ref.filename &&
            a.mimeType === ref.content_type &&
            typeof a.content !== "string" &&
            a.content.byteLength === ref.size,
        );
      const hit = candidates[0];
      if (candidates.length !== 1 || used.has(hit.i) || typeof hit.a.content === "string")
        throw Error("No unique attachment");
      used.add(hit.i);
      const bytes = Buffer.from(new Uint8Array(hit.a.content));
      validateFile(ref, bytes);
      if (existing.has(ref.key)) {
        if (existing.get(ref.key) !== sha(bytes)) throw Error("Stored original differs");
        continue;
      }
      if (files.has(ref.key)) throw Error("Duplicate recovered file");
      files.set(ref.key, { bytes, mail: { message_sha256: selected.sha256, index_sha256: pin } });
    }
  }
  return files;
}
