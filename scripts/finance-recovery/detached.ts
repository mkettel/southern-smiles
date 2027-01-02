import { spawnSync } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { checkedLocal, privateFolder } from "./local-files";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const summary = z.strictObject({
  report_sha256: digest,
  rows: z.number().int().positive(),
  posted: z.number().int().nonnegative(),
  tables: z.number().int().positive(),
  documents: z.number().int().nonnegative(),
  missing: z.number().int().nonnegative(),
});

// Optional second pass with the temporary key only. Do not use this process
// to locate a permanent key, load live credentials or create a restore receipt.
export function checkDetached(
  reader: string,
  readerPin: string,
  file: string,
  filePin: string,
  temporaryKey: string,
) {
  if (
    path.basename(reader) !== "recover.mjs" ||
    !file.endsWith(".drill") ||
    !path.isAbsolute(file) ||
    /[*,]/.test(file + reader)
  )
    throw Error("Use an offline kit with a temporary drill");
  const folder = privateFolder(path.dirname(reader));
  checkedLocal(reader, readerPin, 16 * 1024 * 1024);
  const child = spawnSync(
    process.execPath,
    [
      "--permission",
      ...["recover.mjs", "licenses.txt", "pglite.wasm", "pglite.data"].map(
        (name) => "--allow-fs-read=" + path.join(folder, name),
      ),
      "--allow-fs-read=" + file,
      reader,
      "check",
      file,
    ],
    {
      cwd: folder,
      encoding: "utf8",
      timeout: 240000,
      maxBuffer: 65536,
      input: temporaryKey,
      env: {
        NODE_ENV: "production",
        FINANCE_READER_SHA256: readerPin,
        FINANCE_EXPECTED_SHA256: digest.parse(filePin),
      },
    },
  );
  if (child.status !== 0 && child.status !== 2) throw Error("Restricted offline reader failed");
  const result = summary.parse(JSON.parse(child.stdout));
  if ((child.status === 2) !== result.missing > 0) throw Error("Inconsistent detached status");
  return { ...result, reader_sha256: readerPin };
}
