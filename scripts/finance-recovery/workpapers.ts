import path from "node:path";
import { z } from "zod";
import { checkedLocal, privateFolder } from "./local-files";
import { practice, sha } from "./source";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const maxFile = 25 * 1024 * 1024;
const maxBytes = 100 * 1024 * 1024;
const index = z.strictObject({
  version: z.literal(1),
  practice: z.literal(practice),
  files: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,130}\.(?:pdf|png|csv|xlsx)$/),
        source: z.enum(["payroll", "bank", "lender", "tax", "accountant", "asset", "opening", "supplier"]),
        period: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/),
        reference: z.string().trim().min(3).max(160),
        sha256: hash,
      }),
    )
    .min(1)
    .max(2000),
});
const envelope = z.strictObject({ index: z.string(), sha256: hash, contents: z.array(z.string()).max(2000) });
export type Workpapers = z.output<typeof envelope>;

function parseList(raw: string, checksum: string) {
  if (sha(raw) !== checksum) throw Error("Evidence list changed");
  const list = index.parse(JSON.parse(raw));
  const keys = new Set<string>();
  for (const file of list.files) {
    const key = file.name.toLowerCase();
    if (keys.has(key)) throw Error("Repeated evidence file");
    keys.add(key);
  }
  return list.files;
}

function checkFile(name: string, data: Buffer) {
  if (!data.length || data.length > maxFile || data.includes("PRIVATE KEY-----"))
    throw Error("Invalid workpaper");
  if (
    name.endsWith(".pdf") &&
    (data.subarray(0, 5).toString() !== "%PDF-" || !data.subarray(-2048).includes("%%EOF"))
  )
    throw Error("Invalid PDF");
  if (
    name.endsWith(".png") &&
    (!data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
      !data.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex")))
  )
    throw Error("Invalid PNG");
  if (
    name.endsWith(".xlsx") &&
    (!data.subarray(0, 4).equals(Buffer.from("504b0304", "hex")) ||
      !data.includes("[Content_Types].xml") ||
      !data.includes("xl/workbook.xml") ||
      data.includes("vbaProject.bin"))
  )
    throw Error("Invalid workbook");
  if (
    name.endsWith(".csv") &&
    (data.includes(0) || !new TextDecoder("utf-8", { fatal: true }).decode(data).trim())
  )
    throw Error("Invalid CSV");
}

export function verifiedWorkpapers(input: Workpapers) {
  const bundle = envelope.parse(input);
  const rows = parseList(bundle.index, bundle.sha256);
  if (bundle.contents.length !== rows.length) throw Error("Missing evidence file");
  let total = 0;
  return rows.map((file, i) => {
    const data = Buffer.from(bundle.contents[i], "base64");
    total += data.length;
    if (total > maxBytes || sha(data) !== file.sha256 || data.toString("base64") !== bundle.contents[i])
      throw Error("Incomplete evidence bundle");
    checkFile(file.name, data);
    return { ...file, data };
  });
}

// This is deliberately opt-in. Never walk Downloads, mail, or household files.
// Only a reviewed, independently pinned inventory is trusted for inclusion.
export function collectWorkpapers(dir?: string, pin?: string): Workpapers | undefined {
  if (dir === undefined && pin === undefined) return undefined;
  if (!dir || !pin) throw Error("Incomplete evidence configuration");
  const root = privateFolder(dir);
  const raw = checkedLocal(path.join(root, "evidence.json"), pin, 1024 * 1024).toString("utf8");
  let total = 0;
  const contents = parseList(raw, pin).map((file) => {
    const data = checkedLocal(path.join(root, file.name), file.sha256, maxFile);
    if ((total += data.length) > maxBytes) throw Error("Use a smaller evidence set");
    checkFile(file.name, data);
    return data.toString("base64");
  });
  return { index: raw, sha256: pin, contents };
}
