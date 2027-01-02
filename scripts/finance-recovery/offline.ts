import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { csvBundle } from "../../lib/finance-download";
import { invoiceRefs, readOriginal, type InvoiceFile } from "../../lib/finance-originals";
import { openArchive, type Archive } from "./archive";
import type { MailFile } from "./invoice-mail";
import { checkedLocal, privateFolder, writeMember } from "./local-files";
import { reportFingerprints, restore } from "./restore";
import { practice, sha, verifySource, type Source } from "./source";
import { verifiedWorkpapers } from "./workpapers";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const marker = "inventory.json";
const inventory = z.strictObject({
  version: z.literal(1),
  practice: z.literal(practice),
  archive_sha256: digest,
  report_sha256: digest,
  missing: z.number().int().nonnegative(),
  files: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,148}$/),
        sha256: digest,
        bytes: z
          .number()
          .int()
          .positive()
          .max(768 * 1024 * 1024),
      }),
    )
    .min(1),
});

function documentIndex(archive: Archive, save: (name: string, data: Buffer) => void) {
  const files = new Map<string, InvoiceFile>();
  for (const file of JSON.parse(archive.source.data.accounting_invoice_files ?? "[]") as InvoiceFile[]) {
    files.set(file.event_id + "/" + file.attachment_id, file);
  }
  const external = new Map(archive.documents.map((f) => [f.key, f]));
  const docs: {
    type: string;
    relation: string;
    member: string | null;
    sha256: string | null;
    mail?: MailFile["mail"];
  }[] = [];
  const add = (type: string, relation: string, data?: Buffer, mail?: MailFile["mail"]) => {
    // Never use untrusted filenames or e-mail attachment IDs as paths.
    const extension =
      data?.subarray(0, 5).toString() === "%PDF-"
        ? "pdf"
        : data?.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
          ? "png"
          : "bin";
    const member = data ? "document-" + String(docs.length + 1).padStart(5, "0") + "." + extension : null;
    if (member && data) save(member, data);
    docs.push({ type, relation, member, sha256: data ? sha(data) : null, mail });
  };
  for (const ref of invoiceRefs(JSON.parse(archive.source.data.supply_invoice_events))) {
    const stored = files.get(ref.key),
      extra = external.get(ref.key);
    const data = stored
      ? readOriginal(ref, stored)
      : extra
        ? Buffer.from(extra.content, "base64")
        : undefined;
    add("supplier", ref.key, data, extra?.mail);
  }
  for (const file of JSON.parse(archive.source.data.accounting_adjustment_files ?? "[]")) {
    const data = Buffer.from(file.pdf_base64, "base64");
    if (data.toString("base64") !== file.pdf_base64 || sha(data) !== file.sha256)
      throw Error("Invalid adjustment copy");
    add("adjustment", file.adjustment_id, data);
  }
  if (docs.filter((d) => !d.member).length !== archive.missing.length)
    throw Error("Document inventory mismatch");
  return docs;
}

export async function extractOffline(
  filename: string,
  expected: string,
  privateKey: string,
  destination: string,
) {
  const bytes = checkedLocal(filename, expected, 768 * 1024 * 1024);
  const archive = await openArchive(bytes.toString("utf8"), privateKey);
  const checks = await restore(archive.source);
  const dir = privateFolder(destination, true);
  const files: ReturnType<typeof writeMember>[] = [];
  const save = (name: string, value: Buffer | string) => {
    files.push(writeMember(dir, name, value));
  };
  const { data, ...meta } = archive.source;
  save("catalog.json", JSON.stringify(meta));
  for (const entry of meta.manifest) save("rows-" + entry.name + ".json", data[entry.name]);
  const docs = documentIndex(archive, save);
  save("documents.json", JSON.stringify(docs, null, 2));
  if (archive.workpapers) {
    const mapping = verifiedWorkpapers(archive.workpapers).map(({ data, ...info }, i) => {
      const member = "workpaper-" + String(i + 1).padStart(5, "0") + path.extname(info.name);
      save(member, data);
      return { ...info, member };
    });
    save("evidence.json", archive.workpapers.index);
    save("workpapers.json", JSON.stringify(mapping, null, 2));
  }
  const again = reportFingerprints(data, meta.captured, meta.connectionStates, (pack) => {
    const previous = checks.packages[pack.dates.from.slice(0, 4)];
    if (previous?.digest !== pack.digest) throw Error("Annual reports changed");
    save("reports-" + pack.dates.from + "-" + pack.dates.through + ".zip", Buffer.from(csvBundle(pack)));
  });
  if (
    again.rawLedger !== checks.rawLedger ||
    JSON.stringify(again.packages) !== JSON.stringify(checks.packages)
  )
    throw Error("Statement output changed");
  const stamp = inventory.parse({
    version: 1,
    practice,
    archive_sha256: expected,
    report_sha256: sha(JSON.stringify(checks)),
    missing: archive.missing.length,
    files,
  });
  // The marker is written last. A directory with no independently pinned
  // inventory must be treated as unverified, even if it contains all the rows.
  const pin = writeMember(dir, marker, JSON.stringify(stamp, null, 2));
  return { inventory_sha256: pin.sha256, files: files.length, missing: stamp.missing, rows: checks.rows };
}

export async function verifyOffline(destination: string, pin: string) {
  const dir = privateFolder(destination);
  const stamp = inventory.parse(
    JSON.parse(checkedLocal(path.join(dir, marker), pin, 64 * 1024 * 1024).toString("utf8")),
  );
  const seen = new Set([marker]);
  const data: Source["data"] = {};
  let catalog: Omit<Source, "data"> | undefined;
  for (const file of stamp.files) {
    if (seen.has(file.name)) throw Error("Repeated member");
    seen.add(file.name);
    const payload = checkedLocal(path.join(dir, file.name), file.sha256, file.bytes);
    if (payload.length !== file.bytes) throw Error("Truncated member");
    if (file.name === "catalog.json") catalog = JSON.parse(payload.toString("utf8"));
    const match = /^rows-([a-z_]+)\.json$/.exec(file.name);
    if (match) data[match[1]] = payload.toString("utf8");
  }
  if (!catalog || fs.readdirSync(dir).some((name) => !seen.has(name))) throw Error("Unexpected inventory");
  const source = { ...catalog, data };
  verifySource(source);
  const checks = await restore(source);
  if (sha(JSON.stringify(checks)) !== stamp.report_sha256) throw Error("Reports differ from archive");
  return {
    files: stamp.files.length,
    missing: stamp.missing,
    rows: checks.rows,
    posted: checks.postedEntries,
  };
}

async function run() {
  process.umask(0o077);
  const [mode, file, dest, flag] = process.argv.slice(2);
  if (mode === "verify" && file && !dest)
    return verifyOffline(file, process.env.FINANCE_INVENTORY_SHA256 ?? "");
  if (mode !== "extract" || !file || !dest || flag !== "--private-plaintext" || process.stdin.isTTY)
    throw Error("Use an offline private pipe and explicitly authorize plaintext output");
  return extractOffline(file, process.env.FINANCE_EXPECTED_SHA256 ?? "", fs.readFileSync(0, "utf8"), dest);
}

if (process.argv[1]?.endsWith("/offline.ts"))
  run()
    .then((result) => {
      console.log(JSON.stringify(result));
      if (result.missing) process.exitCode = 2;
    })
    .catch(() => {
      console.error("Offline recovery failed. Treat any output as sensitive and incomplete.");
      process.exitCode = 1;
    });
