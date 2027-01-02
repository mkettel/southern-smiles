import fs from "node:fs";
import path from "node:path";
import { isBuiltin } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { privateFolder, writeMember } from "./local-files";

const root = fileURLToPath(new URL("../../", import.meta.url));
const deps = ["@electric-sql/pglite", "jose", "fflate", "zod"];
function notices() {
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  return deps
    .map((name) => {
      const mod = "node_modules/" + name;
      const folder = path.join(root, mod);
      const pkg = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
      if (pkg.name !== name || pkg.version !== lock.packages[mod].version)
        throw Error("Check dependency tree");
      const license = fs.readFileSync(path.join(folder, name === "jose" ? "LICENSE.md" : "LICENSE"), "utf8");
      return name + " " + pkg.version + "\n" + license;
    })
    .join("\n\n");
}

// Build locally from the reviewed lockfile. Include no site, Git history,
// configuration, customer data or live database adapters in the recovery kit.
export async function buildKit(destination: string) {
  const dir = privateFolder(destination, true);
  const files = ["pglite.wasm", "pglite.data"].map((name) =>
    writeMember(dir, name, fs.readFileSync(path.join(root, "node_modules/@electric-sql/pglite/dist", name))),
  );
  files.push(writeMember(dir, "licenses.txt", notices()));
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["scripts/finance-recovery/portable.ts"],
    platform: "node",
    format: "esm",
    target: "node25",
    bundle: true,
    treeShaking: true,
    write: false,
    metafile: true,
    logLevel: "silent",
    // PGlite 0.3's generated NODEFS initializes its flag map via an internal
    // Node binding. Use the public read-only flag constants instead. The
    // permission-restricted reader must not have any native binding access.
    define: { KIT_FILES: JSON.stringify(files), "process.binding": "fsFlagsOnly" },
    banner: {
      js: `import { constants as publicFlags } from "node:fs";
function fsFlagsOnly(name) {
  if (name !== "constants") throw new Error("Unsupported runtime request");
  return { fs: publicFlags };
}`,
    },
    plugins: [
      {
        name: "offline-only",
        setup(b) {
          // These live and spreadsheet adapters share modules with validators.
          // Drop unused imports. If reachable, the inventory check below fails.
          b.onResolve({ filter: /^(resend|postal-mime|write-excel-file\/node)$/ }, (a) => ({
            path: a.path,
            external: true,
            sideEffects: false,
          }));
        },
      },
    ],
  });
  const [meta] = Object.values(result.metafile.outputs);
  if (
    result.warnings.length ||
    result.outputFiles.length !== 1 ||
    meta.imports.some(
      (i) =>
        !isBuiltin(i.path) ||
        ![
          "crypto",
          "fs",
          "fs/promises",
          "module",
          "path",
          "url",
          "util",
          "zlib",
          "stream",
          "stream/promises",
        ].includes(i.path.replace(/^node:/, "")),
    )
  )
    throw Error("Review offline reader dependencies");
  for (const [file, source] of Object.entries(meta.inputs)) {
    if (!source.bytesInOutput || file === "<define:KIT_FILES>") continue;
    const runtime = deps.some((dep) => file.startsWith("node_modules/" + dep + "/"));
    if (!runtime && !/^(?:lib|scripts\/finance-recovery)\/[a-z0-9-]+\.ts$/.test(file))
      throw Error("Unexpected reader code: " + file);
  }
  const reader = writeMember(dir, "recover.mjs", Buffer.from(result.outputFiles[0].contents));
  return { reader, files };
}
if (process.argv[1]?.endsWith("/build-kit.ts")) {
  process.umask(0o077);
  buildKit(process.argv[2] ?? "")
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch(() => {
      console.error("Unable to build an approved offline reader. Do not use any partial output.");
      process.exitCode = 1;
    });
}
