import fs from "node:fs";
import path from "node:path";
import { compactDecrypt, CompactEncrypt, importSPKI, importPKCS8 } from "jose";
import { z } from "zod";
import { sha, practice } from "../finance-recovery/source";

const wrap = "RSA-OAEP-256",
  algorithm = "A256GCM",
  purpose = "ss-retirement-v1";
const block = 8 * 1024 * 1024;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const file = z.object({
  sha256: hash,
  bytes: z
    .number()
    .int()
    .positive()
    .max(256 * 1024 * 1024),
});
const contents = z.object({
  version: z.literal(1),
  practice: z.literal(practice),
  scope_sha256: hash,
  issues: z.array(z.string()).max(0),
  inventory: z.record(z.string(), file).refine((files) => Object.keys(files).length > 0),
});
const members = z.object({
  practice: z.literal(practice),
  version: z.literal(1),
  manifest: hash,
  files: z.array(file.extend({ name: z.string(), pieces: z.array(hash).min(1).max(32) })).min(3),
});

function dir(d: string, create = false) {
  if (
    !path.isAbsolute(d) ||
    path.resolve(d) !== d ||
    d === process.cwd() ||
    d.startsWith(process.cwd() + path.sep)
  )
    throw Error("Use absolute, private paths outside repo");
  if (create) {
    const parent = path.dirname(d);
    if (fs.realpathSync(parent) !== parent) throw Error("Unexpected parent");
    fs.mkdirSync(d, { mode: 0o700 });
  }
  const stat = fs.lstatSync(d);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0 ||
    fs.realpathSync(d) !== d
  )
    throw Error("Private local directory required");
}
function target(root: string, key: string) {
  if (
    !key ||
    key.length > 800 ||
    key.split("/").some((s) => !s || s === "." || s === ".." || /[\\:\u0000-\u001F]/.test(s))
  )
    throw Error("Invalid name");
  return path.join(root, key);
}
function read(name: string, limit = 256 * 1024 * 1024) {
  const s = fs.lstatSync(name);
  if (
    !s.isFile() ||
    s.nlink !== 1 ||
    s.uid !== process.getuid?.() ||
    s.size > limit ||
    fs.realpathSync(name) !== name
  )
    throw Error("Unsafe source");
  const fd = fs.openSync(name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const f = fs.fstatSync(fd);
    if (f.dev !== s.dev || f.ino !== s.ino || f.size !== s.size) throw Error("Source changed");
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function store(root: string, name: string, content: string | Buffer) {
  const dest = target(root, name);
  fs.mkdirSync(path.dirname(dest), { mode: 0o700, recursive: true });
  if (fs.realpathSync(path.dirname(dest)) !== path.dirname(dest)) throw Error("Unexpected destination");
  fs.writeFileSync(dest, content, { mode: 0o600, flag: "wx", flush: true });
  const tag = sha(content);
  if (sha(read(dest)) !== tag) throw Error("Storage error");
  return tag;
}
function verifyManifest(raw: Buffer, expected: string) {
  if (sha(raw) !== hash.parse(expected)) throw Error("Untrusted checklist");
  const plan = contents.parse(JSON.parse(raw.toString("utf8")));
  return new Map([
    ["manifest.json", { sha256: expected, bytes: raw.byteLength }],
    ["scope.json", { sha256: plan.scope_sha256, bytes: null }],
    ...Object.entries(plan.inventory).map(([k, v]) => ["records/" + k, v] as const),
  ] as [string, { sha256: string; bytes: number | null }][]);
}

export async function sealRecords(root: string, dest: string, trustedManifest: string, publicKey: string) {
  dir(root);
  const key = await importSPKI(publicKey, wrap);
  const records = verifyManifest(read(target(root, "manifest.json")), trustedManifest);
  if (dest.startsWith(root + path.sep)) throw Error("Use a separate directory");
  dir(dest, true);
  const encrypt = (b: Buffer, part: string) =>
    new CompactEncrypt(b).setProtectedHeader({ alg: wrap, enc: algorithm, typ: purpose, part }).encrypt(key);
  const files = [];
  let counter = 0;
  for (const [name, expected] of records) {
    const data = read(target(root, name));
    if ((expected.bytes !== null && data.byteLength !== expected.bytes) || sha(data) !== expected.sha256)
      throw Error("Evidence changed since validation");
    const pieces = [];
    for (let start = 0; start < data.length; start += block) {
      const part = String(++counter) + ".jwe";
      pieces.push(store(dest, part, await encrypt(data.subarray(start, start + block), part)));
    }
    files.push({ name, bytes: data.length, sha256: expected.sha256, pieces });
  }
  const inventory = members.parse({ version: 1, practice, manifest: trustedManifest, files });
  // The encrypted index is the completion marker. Partial folders have no valid index.
  const encrypted = await encrypt(Buffer.from(JSON.stringify(inventory)), "index.jwe");
  return { files: files.length, parts: counter, index_sha256: store(dest, "index.jwe", encrypted) };
}

export async function recoverRecords(root: string, dest: string, trustedIndex: string, privateKey: string) {
  dir(root);
  const key = await importPKCS8(privateKey, wrap);
  async function open(part: string, expected: string) {
    const blob = read(target(root, part), part === "index.jwe" ? 64 * 1024 * 1024 : 12 * 1024 * 1024);
    if (sha(blob) !== hash.parse(expected)) throw Error("Wrong encrypted checksum");
    const result = await compactDecrypt(blob.toString("ascii"), key, {
      keyManagementAlgorithms: [wrap],
      contentEncryptionAlgorithms: [algorithm],
    });
    if (result.protectedHeader.typ !== purpose || result.protectedHeader.part !== part)
      throw Error("Wrong archive");
    return Buffer.from(result.plaintext);
  }
  const index = members.parse(JSON.parse((await open("index.jwe", trustedIndex)).toString("utf8")));
  if (dest.startsWith(root + path.sep)) throw Error("Separate directory required");
  const seen = new Set<string>();
  for (const f of index.files) {
    target(dest, f.name);
    if (seen.has(f.name.toLowerCase())) throw Error("Repeated path");
    seen.add(f.name.toLowerCase());
  }
  if (index.files[0].name !== "manifest.json" || index.files[1].name !== "scope.json")
    throw Error("Required records missing");
  dir(dest, true);
  let expected: ReturnType<typeof verifyManifest> | undefined,
    counter = 0;
  for (const f of index.files) {
    const blocks = [];
    for (const tag of f.pieces) blocks.push(await open(String(++counter) + ".jwe", tag));
    const data = Buffer.concat(blocks);
    if (data.length !== f.bytes || sha(data) !== f.sha256) throw Error("Damaged member");
    if (!expected) expected = verifyManifest(data, index.manifest);
    const original = expected.get(f.name);
    if (!original || original.sha256 !== f.sha256 || (original.bytes !== null && original.bytes !== f.bytes))
      throw Error("Wrong record");
    expected.delete(f.name);
    store(dest, f.name, data);
  }
  if (!expected || expected.size) throw Error("Missing required records");
  return { files: seen.size, manifest_sha256: index.manifest };
}
async function run() {
  process.umask(0o077);
  const [mode, root, dest, checksum] = process.argv.slice(2);
  if (mode === "seal") {
    const pem = fs.readFileSync(process.env.FINANCE_PUBLIC_KEY_FILE ?? "", "utf8");
    if (sha(pem) !== process.env.FINANCE_PUBLIC_KEY_SHA256) throw Error("Public key mismatch");
    return sealRecords(root, dest, checksum, pem);
  }
  if (mode === "restore" && !process.stdin.isTTY)
    return recoverRecords(root, dest, checksum, fs.readFileSync(0, "utf8"));
  throw Error("Expected seal or restore");
}
if (process.argv[1]?.endsWith("/vault.ts"))
  run()
    .then((r) => console.log(JSON.stringify(r)))
    .catch(() => {
      console.error("Archive verification failed; treat partial output as incomplete.");
      process.exitCode = 1;
    });
