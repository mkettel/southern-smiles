import fs from "node:fs";
import { createHash } from "node:crypto";
import { z } from "zod";
import pins from "./migration-pins.json";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^(?:[0-9]{3}|[0-9]{14})$/);
const file = z.strictObject({
  name: z.string().regex(/^(?:[0-9]{3}|[0-9]{14})_[a-z0-9_]+\.sql$/),
  sha256: digest,
  sql: z
    .string()
    .min(1)
    .max(1024 * 1024),
});
const logged = z.strictObject({
  version: id,
  name: z.string().regex(/^[a-z0-9_]+$/),
  statements: z.number().int().nonnegative(),
  sha256: digest.nullable(),
});
const history = z.strictObject({
  version: z.literal(1),
  project: z.array(file).min(1),
  recorded: z.array(logged),
  sha256: digest,
});
export type MigrationHistory = z.infer<typeof history>;
type Project = MigrationHistory["project"];
const version = (name: string) => name.split("_")[0];
const base = (name: string) => name.slice(name.indexOf("_") + 1, -4);
const canonical = (s: string) => s.replace(/^[\r\n\t ]+|[\r\n\t ]+$/g, "");

// Only pinned project file names + bytes. Never follow a local link or derive
// a path from a hosted name. Source files may include historical data changes.
export function projectMigrations(): Project {
  const root = new URL("../../supabase/migrations/", import.meta.url);
  const names = fs.readdirSync(root, { withFileTypes: true });
  return Object.entries(pins)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([v, pin]) => {
      const matches = names.filter((n) => n.name.startsWith(v + "_") && n.name.endsWith(".sql"));
      const f = matches[0];
      if (matches.length !== 1 || !f.isFile()) throw Error("Missing pinned migration");
      const sql = fs.readFileSync(new URL(f.name, root), "utf8");
      if (hash(f.name + "\0" + sql) !== pin) throw Error("Unreviewed migration change");
      return file.parse({ name: f.name, sql, sha256: hash(sql) });
    });
}
// Do not fetch remote SQL. A hosted name is evidence of a registry entry,
// not proof of the current schema, nor proof that a local script ran.
export function migrationSql(project: Project) {
  const names = [
    ...file
      .array()
      .parse(project)
      .map((f) => base(f.name)),
    "backfill_confirmed_bookkeeping_auto_rules",
  ];
  return `select coalesce(jsonb_agg(jsonb_build_object('version',version,'name',name,
 'statements',coalesce(cardinality(statements),0),
 'sha256',encode(sha256(convert_to(trim(both E'\\r\\n\\t ' from array_to_string(statements,E'\\n')),'UTF8')),'hex'))
 order by version),'[]'::jsonb)::text from supabase_migrations.schema_migrations
 where name in (${names.map((v) => "'" + v + "'").join(",")})`;
}
function stamp(project: Project, recorded: MigrationHistory["recorded"]) {
  return hash(
    JSON.stringify([
      project.map((f) => [f.name, f.sha256]),
      recorded.map((r) => [r.version, r.name, r.statements, r.sha256]),
    ]),
  );
}
export function migrationHistory(project: Project, rows: unknown): MigrationHistory {
  const recorded = logged.array().parse(rows);
  return validateHistory({ version: 1, project, recorded, sha256: stamp(project, recorded) });
}
export function validateHistory(input: unknown) {
  const h = history.parse(input);
  if (
    new Set(h.project.map((f) => version(f.name))).size !== h.project.length ||
    new Set(h.recorded.map((r) => r.version)).size !== h.recorded.length ||
    h.project.some((f) => hash(f.sql) !== f.sha256) ||
    h.sha256 !== stamp(h.project, h.recorded)
  )
    throw Error("Migration evidence changed");
  return h;
}
export function migrationSummary(input: MigrationHistory) {
  const h = validateHistory(input);
  const matches = h.recorded.filter((r) =>
    h.project.some((f) => base(f.name) === r.name && hash(canonical(f.sql)) === r.sha256),
  );
  return {
    projectFiles: h.project.length,
    hostedRecords: h.recorded.length,
    matchedSql: matches.length,
    differentVersion: matches.filter(
      (r) => !h.project.some((f) => f.name === r.version + "_" + r.name + ".sql"),
    ).length,
    unmatchedRecords: h.recorded.length - matches.length,
    digest: h.sha256,
  };
}
